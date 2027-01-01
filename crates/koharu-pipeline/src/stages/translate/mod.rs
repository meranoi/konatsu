//! Translation: a turn per page in page order, after a history of the
//! project's earlier pages as they are now, so a fix the user made to a name is
//! what the model reads next, and closing the project loses nothing. A page is
//! its texts as a JSON object numbered in reading order, and its answer must
//! keep the keys, held to a schema; an answer echoing the page before's is
//! asked again without the history it copied. A text given back unchanged, such
//! as a copyright line or a "!?", is in the target's script already, so it
//! keeps its own lettering.

mod conversation;
mod model;
mod placement;
mod turn;

use std::collections::HashMap;

use anyhow::{Context as _, Result, ensure};
use base64::Engine as _;
use icu_experimental::displaynames::{
    DisplayNamesOptions, DisplayNamesPreferences,
    multi::{LanguageDisplayNames, LocaleDisplayNamesFormatter},
};
use icu_locale::LocaleExpander;
use icu_locale_core::{LanguageIdentifier, Locale, langid, subtags::language};
use indoc::formatdoc;
use koharu_llm::rig::{completion::Reasoning, driver::DynModel};
use koharu_scene::{Block, LayerId, Op, PageId, Project, StoryTag, StoryTagId};
use serde::{Deserialize, Deserializer, Serialize, de::Error as _};
use serde_json::{Value, json};
use tokio::sync::OwnedMutexGuard;
use tracing::{Instrument as _, info_span};

pub(crate) use self::conversation::{Conversation, Conversations};
use self::{conversation::Exchange, turn::Turn};
use super::{Member, Stopped, Task, action, key, writable};
use crate::{PipelineConfig, Stage};

/// How the translator builds each page's prompt: with the project's story
/// context, or as Koharu always has.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[derive(specta::Type)]
pub enum TranslationSchema {
    /// Pinned lines first, with the types' and speakers' instructions and
    /// each line's action context.
    #[default]
    ContextIntegrated,
    /// Reading order and Koharu's original prompt.
    Legacy,
    /// Pinned lines first and Koharu's original prompt.
    LegacyPinned,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
#[derive(specta::Type)]
pub struct TranslatorConfig {
    /// A `vendor/model` reference, as koharu-llm connects one.
    pub model: String,
    /// A language CLDR names in English.
    #[serde(deserialize_with = "target")]
    #[specta(type = String)]
    pub target: LanguageIdentifier,
    /// The user's own instructions to the model, in any language and form,
    /// such as a name's spelling or the tone; they follow Koharu's own system
    /// prompt as written, and can't replace it.
    pub instructions: String,
    /// Whether each page's turn shows the model the page itself beside its
    /// texts, as an image goes with a chat message to OpenAI's and Gemini's
    /// models; a model that reads no images goes without it.
    pub vision: bool,
    /// How much the model reasons before it answers: off, or one of rig's
    /// portable levels after OpenAI's `reasoning_effort`, written as one word;
    /// the model's own default when unset. rig refuses off for a model that
    /// can't stop reasoning.
    #[serde(with = "koharu_llm::reasoning")]
    #[specta(type = Option<String>)]
    pub reasoning: Option<Reasoning>,
    /// Which translation schema to use, with the project's story context or
    /// Koharu's original prompt.
    pub schema: TranslationSchema,
}

impl Default for TranslatorConfig {
    fn default() -> Self {
        Self {
            // On 16 Blue Archive pages 9B read names and meaning that 2B
            // missed, such as Shale for シャーレ where 2B wrote "tray", at
            // about twice the decoding time.
            model: "koharu/index-translate-9b".to_owned(),
            target: langid!("en"),
            instructions: String::new(),
            vision: false,
            reasoning: None,
            schema: TranslationSchema::ContextIntegrated,
        }
    }
}

/// The system prompt: Index-Translate's structured-data template in English,
/// as bilibili/Index-Translate's `docs/prompts.md` gives it
/// (93ac63774d1c6939aec05e6f0f191bf90f225365, Apache-2.0), for the JSON the
/// answer is parsed by; in context-integrated translation, the context notes
/// explanation and the tag glossary; then the user's instructions as they wrote
/// them, whatever their form.
fn system(config: &TranslatorConfig, glossary: Option<&str>) -> Result<String> {
    let template = match config.schema {
        TranslationSchema::Legacy | TranslationSchema::LegacyPinned => formatdoc! {"
            Translate the manga text in each message into {target}. Each message is a page's texts as a JSON object, numbered in reading order: translate only the values, and never alter the structure or the keys. Output only the translated JSON, without any explanation.",
            target = name(&config.target)?,
        },
        TranslationSchema::ContextIntegrated => {
            let mut template = formatdoc! {"
                Translate the manga text in each message into {target}. Each message is one page's lines from a manga story as a JSON object, numbered in reading order: the keys are line numbers showing the order the story is read, not text. Translate only the values, and never alter the structure or the keys. Output only the translated JSON, without any explanation.

                A page message may begin with \"{context_notes}\" before the JSON. The notes describe the lines' types, speakers, and action context. Use them as guidance only; never translate them or include them in the answer.",
                target = name(&config.target)?,
                context_notes = CONTEXT_NOTES,
            };
            if let Some(glossary) = glossary {
                template.push_str("\n\n");
                template.push_str(glossary);
            }
            template
        }
    };
    Ok(match config.instructions.trim() {
        "" => template,
        instructions => formatdoc! {"
            {template}

            {instructions}",
            template = template,
            instructions = instructions,
        },
    })
}

fn target<'de, D: Deserializer<'de>>(deserializer: D) -> Result<LanguageIdentifier, D::Error> {
    let target = LanguageIdentifier::deserialize(deserializer)?;
    name(&target).map_err(D::Error::custom)?;
    Ok(target)
}

/// The heading of a page's context notes, as the system prompt names them.
const CONTEXT_NOTES: &str = "Context notes (do not translate; use only as guidance):";

/// What a line's Story tab says about it, as the context notes give it.
#[derive(Serialize)]
struct LineContext {
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    speakers: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    context: Option<String>,
}

/// A page's texts, the page as a JPEG in base 64 when the model sees it, and
/// the pages before it.
struct Page {
    /// Each block and its source's language.
    blocks: Vec<(LayerId, LanguageIdentifier)>,
    texts: Vec<String>,
    image: Option<String>,
    history: Vec<Exchange>,
    /// The page's context notes, when any line has them.
    context: Option<String>,
    /// The project's tag glossary, when any tag has an instruction.
    glossary: Option<String>,
}

pub(crate) async fn translate(
    task: &Task,
    config: &PipelineConfig,
    mut conversation: OwnedMutexGuard<Conversation>,
) -> Result<()> {
    let member = &task.members[0];
    let translator = config.translator.clone();
    let (read, vision, target, schema) = (
        member.clone(),
        translator.vision,
        translator.target.clone(),
        translator.schema,
    );
    let page = tokio::task::spawn_blocking(move || {
        let _span = info_span!("read", stage = %Stage::Translate, page = read.index + 1).entered();
        page(&read, vision, &target, schema)
    })
    .await??;
    let Some(page) = page else {
        return Ok(());
    };
    let conversation = &mut *conversation;
    let model = match key(Stage::Translate, config) {
        // A local model loads on the GPU thread, which only hands it over:
        // its engine runs on a thread of its own, so the turn waits off the
        // GPU thread, and the other stages go on.
        Some(key) => {
            let (reference, images) = (translator.model.clone(), translator.vision);
            task.inference(&[member], move |models| {
                let model = models.get(&key, |_| model::load(&reference, images))?;
                Ok(DynModel::clone(model))
            })
            .await?
        }
        None => {
            task.started(&[member]);
            conversation.hosted(&translator).await?
        }
    };
    let system = system(&translator, page.glossary.as_deref())?;
    let turn = Turn::new(
        system,
        target_lang(&translator.target),
        &page.texts,
        page.context.as_deref(),
        page.image.as_deref(),
        translator.reasoning,
    );
    let answer = turn
        .take(conversation, &page.history, &model)
        .instrument(info_span!("llm", texts = page.texts.len()));
    let translations = tokio::select! {
        answer = answer => answer?,
        () = member.cancel.cancelled() => return Err(Stopped.into()),
    };
    let translated = page
        .blocks
        .into_iter()
        .zip(translations)
        .map(|((block, source), text)| Translated {
            block,
            source,
            text,
            placed: None,
        })
        .collect();
    // Placing measures the texts, which waits for a font that isn't in yet,
    // so it's done before the project is held to write them.
    let (read, target) = (member.clone(), translator.target.clone());
    let translated = tokio::task::spawn_blocking(move || {
        let _span = info_span!("place", stage = %Stage::Translate, page = read.index + 1).entered();
        let project = read.session.lock().project();
        placed(&project, read.page, translated, &target)
    })
    .await??;
    member
        .apply(Stage::Translate, move |session| {
            Ok(written(&session.project(), translated, &translator))
        })
        .await
}

/// `blocks` in the order `schema` reads them: pinned lines first for
/// context-integrated and legacy pinned-order translation, and the page's
/// reading order for legacy.
fn in_order<'p>(
    project: &Project,
    mut blocks: Vec<(LayerId, &'p Block)>,
    schema: TranslationSchema,
) -> Vec<(LayerId, &'p Block)> {
    if matches!(
        schema,
        TranslationSchema::ContextIntegrated | TranslationSchema::LegacyPinned
    ) {
        project.pinned_first(&mut blocks);
    }
    blocks
}

/// The tag `value` names in `tags`, or `None` when it's unknown or deleted.
fn find_tag<'a>(tags: &'a [StoryTag], value: &Value) -> Option<&'a StoryTag> {
    let id = value.as_str()?.parse::<StoryTagId>().ok()?;
    tags.iter().find(|tag| tag.id == id)
}

/// What `layer`'s Story tab says about it: its type, speakers, and action
/// context, with unknown or deleted tags left out; `None` when it has none.
fn line_context(project: &Project, layer: LayerId) -> Option<LineContext> {
    let layer = project.layer(layer).ok()?;
    let story = layer.attributes.get("story")?;
    let meta = project.meta();
    let kind = story
        .get("type")
        .and_then(|value| find_tag(&meta.types, value))
        .map(|tag| tag.name.trim())
        .filter(|name| !name.is_empty())
        .map(str::to_owned);
    let speakers: Vec<String> = story
        .get("speakers")
        .and_then(Value::as_array)
        .map(|ids| {
            ids.iter()
                .filter_map(|id| find_tag(&meta.speakers, id))
                .map(|tag| tag.name.trim())
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let context = story
        .get("context")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|context| !context.is_empty())
        .map(str::to_owned);
    (kind.is_some() || !speakers.is_empty() || context.is_some()).then_some(LineContext {
        kind,
        speakers,
        context,
    })
}

/// The page's context notes, keyed like its JSON texts; `None` when no line
/// has any context.
fn context_notes(
    project: &Project,
    blocks: &[(LayerId, LanguageIdentifier)],
    keys: &[String],
) -> Option<String> {
    let notes: Vec<String> = blocks
        .iter()
        .zip(keys)
        .filter_map(|((id, _), key)| {
            let context = line_context(project, *id)?;
            let json = serde_json::to_string(&context).expect("a line's context is JSON");
            Some(format!("- {key}: {json}"))
        })
        .collect();
    (!notes.is_empty()).then(|| format!("{CONTEXT_NOTES}\n{}", notes.join("\n")))
}

/// The project's types and speakers with instructions, as the system prompt
/// tells the model; `None` when none has an instruction.
fn glossary(project: &Project) -> Option<String> {
    let meta = project.meta();
    let mut entries = Vec::new();
    for (role, tags) in [("Type", &meta.types), ("Speaker", &meta.speakers)] {
        for tag in tags {
            let (name, instruction) = (tag.name.trim(), tag.instruction.trim());
            if !name.is_empty() && !instruction.is_empty() {
                entries.push(format!("- {role} {name:?}: {instruction}"));
            }
        }
    }
    (!entries.is_empty()).then(|| {
        formatdoc! {"
            The project's text types and speakers mean:
            {entries}
            Use these meanings only as guidance; do not translate or repeat them.",
            entries = entries.join("\n"),
        }
    })
}

/// The page's texts the task works on, in `schema`'s order, the page itself
/// when the model sees it, and the pages before it translated into `target`;
/// `None` when it has no text.
fn page(
    member: &Member,
    vision: bool,
    target: &LanguageIdentifier,
    schema: TranslationSchema,
) -> Result<Option<Page>> {
    // A page with no scan, such as a blank one with typed text, goes
    // without its image.
    let seen = if vision { member.scan()? } else { None };
    let (project, image) = match seen {
        Some((project, scan)) => (project, Some(sight(&scan)?)),
        None => (member.session.lock().project(), None),
    };
    let ordered = in_order(&project, member.blocks(&project), schema);
    let (blocks, texts): (Vec<_>, Vec<_>) = ordered
        .into_iter()
        .filter(|(id, _)| !project.marked(*id, "ignore_translation"))
        .map(|(id, block)| {
            let text = block.source.content.text();
            ((id, block.source.language.clone()), text)
        })
        .filter(|(_, text)| !text.trim().is_empty())
        .unzip();
    let (context, glossary) = match schema {
        TranslationSchema::ContextIntegrated if !texts.is_empty() => (
            context_notes(&project, &blocks, &turn::keys(texts.len())),
            glossary(&project),
        ),
        _ => (None, None),
    };
    Ok((!texts.is_empty()).then(|| Page {
        blocks,
        texts,
        image,
        history: conversation::history(&project, member.page, target, schema),
        context,
        glossary,
    }))
}

/// The longest side of the page a model sees, in pixels: about 1,120 image
/// tokens to Index-Translate, above the 1,024 llama.cpp asks of Qwen-VL
/// models, where the whole scan took 4,050 and read no better.
const SIGHT: u32 = 1280;

/// `scan` at `SIGHT` as a JPEG in base 64. Each pixel averages the scan's
/// under it: a fraction of Lanczos's time, and the page is on the
/// translation's critical path.
fn sight(scan: &image::DynamicImage) -> Result<String> {
    let page = scan.thumbnail(SIGHT, SIGHT).to_rgb8();
    let mut bytes = Vec::new();
    page.write_to(
        &mut std::io::Cursor::new(&mut bytes),
        image::ImageFormat::Jpeg,
    )?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// A block's new translation.
struct Translated {
    block: LayerId,
    /// Its source's language.
    source: LanguageIdentifier,
    text: String,
    /// The patch placing it, unless it isn't written.
    placed: Option<Value>,
}

/// Whether `text` is `block`'s source given back: its clean-up would erase
/// the lettering for the translation to redraw it in another hand.
fn unchanged(block: &Block, text: &str) -> bool {
    text.trim() == block.source.content.text().trim()
}

/// `translated` placed on `page`, as it is now.
fn placed(
    project: &Project,
    page: PageId,
    mut translated: Vec<Translated>,
    target: &LanguageIdentifier,
) -> Result<Vec<Translated>> {
    let texts: Vec<(LayerId, String)> = translated
        .iter()
        .filter(|each| {
            writable(project, each.block).is_some_and(|block| !unchanged(block, &each.text))
        })
        .map(|each| (each.block, each.text.clone()))
        .collect();
    if texts.is_empty() {
        return Ok(translated);
    }
    let mut patches: HashMap<LayerId, Value> = placement::place(project, page, &texts, target)?
        .into_iter()
        .collect();
    for each in &mut translated {
        each.placed = patches.remove(&each.block);
    }
    Ok(translated)
}

/// The ops writing each block's translation, as it's placed, into the project
/// as it is now.
fn written(project: &Project, translated: Vec<Translated>, config: &TranslatorConfig) -> Vec<Op> {
    let target = &config.target;
    let mut ops = Vec::new();
    for each in translated {
        let block = each.block;
        let Some(found) = writable(project, block) else {
            continue;
        };
        let Some(placed) = each.placed else {
            if unchanged(found, &each.text) {
                ops.push(Op::UpdateLayer {
                    layer: block.into(),
                    patch: json!({"translation": null, "cleanup": {"visible": false}}),
                });
            }
            continue;
        };
        ops.push(Op::SetText {
            layer: block.into(),
            text: each.text,
        });
        ops.push(Op::UpdateLayer {
            layer: block.into(),
            patch: placed,
        });
        ops.push(Op::UpdateLayer {
            layer: block.into(),
            patch: json!({"translation": {"language": target}, "cleanup": {"visible": true}}),
        });
        let parameters = json!({"sourceLanguage": each.source, "targetLanguage": target});
        ops.push(Op::SetAttribute {
            layer: block.into(),
            namespace: "c2pa".to_owned(),
            key: "translation".to_owned(),
            value: Some(action("c2pa.translated", &config.model, Some(parameters))),
        });
    }
    ops
}

/// The target as it's named: Chinese by its script, which its region implies,
/// and another language without a region its language implies, as ja-JP is
/// Japanese.
fn named(target: &LanguageIdentifier) -> LanguageIdentifier {
    let mut target = target.clone();
    let expander = LocaleExpander::new_extended();
    if target.language == language!("zh") {
        expander.maximize(&mut target);
        target.region = None;
    } else {
        expander.minimize(&mut target);
    }
    target
}

/// The target as PLaMo 3 Translate's chat template reads `target_lang`: the
/// language and the script it's [`named`] by, in lower case, such as `zh-hans`.
fn target_lang(target: &LanguageIdentifier) -> String {
    let mut target = named(target);
    target.region = None;
    target.to_string().to_ascii_lowercase()
}

/// The target's plain English name from CLDR, such as Simplified Chinese, as
/// it's [`named`]. A language CLDR doesn't name fails, rather than going in as
/// its tag.
fn name(target: &LanguageIdentifier) -> Result<String> {
    let target = named(target);
    let english = DisplayNamesPreferences::from(&langid!("en"));
    let options = DisplayNamesOptions::default();
    let languages = LanguageDisplayNames::try_new(english, options)
        .context("couldn't load CLDR's language names")?;
    ensure!(
        languages.of(target.language).is_some(),
        "CLDR has no English name for {target}"
    );
    let locales = LocaleDisplayNamesFormatter::try_new(english, options)
        .context("couldn't load CLDR's locale names")?;
    Ok(locales.of(&Locale::from(target)).into_owned())
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, atomic::AtomicBool};

    use indoc::indoc;
    use koharu_scene::{Edit, Meta, Rgba, Session, StoryTag, StoryTagId, Uuid};
    use parking_lot::Mutex;
    use petgraph::stable_graph::NodeIndex;
    use tokio_util::sync::CancellationToken;

    use super::*;

    fn member_for(session: &Arc<Mutex<Session>>, page: PageId) -> Member {
        Member {
            run: crate::RunId(0),
            job: NodeIndex::new(0),
            page,
            index: 0,
            blocks: None,
            session: Arc::clone(session),
            cancel: CancellationToken::new(),
            started: Arc::new(AtomicBool::new(false)),
        }
    }

    fn tag(id: &str, name: &str, instruction: &str) -> StoryTag {
        StoryTag {
            id: StoryTagId(Uuid::parse_str(id).expect("a tag id")),
            name: name.to_owned(),
            background: Rgba([1.0, 1.0, 1.0, 1.0]),
            color: Rgba([0.0, 0.0, 0.0, 1.0]),
            instruction: instruction.to_owned(),
        }
    }

    fn context_meta() -> Meta {
        Meta {
            types: vec![
                tag(
                    "00000000-0000-0000-0000-000000000001",
                    "Dialogue",
                    "Spoken aloud.",
                ),
                tag(
                    "00000000-0000-0000-0000-000000000002",
                    "Narration",
                    "Caption text.",
                ),
                tag("00000000-0000-0000-0000-000000000003", "Note", ""),
            ],
            speakers: vec![
                tag(
                    "00000000-0000-0000-0000-000000000011",
                    "Tanaka",
                    "A shopkeeper.",
                ),
                tag("00000000-0000-0000-0000-000000000012", "Unused", ""),
            ],
            ..Default::default()
        }
    }

    #[test]
    fn context_notes_resolve_tags_in_page_order() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut session = Session::create(dir.path().join("test.khr"), context_meta())?;
        let block = |text: &str| {
            json!({"kind": "block", "source": {
                "content": text, "language": "ja",
                "frame": {"box": {"bounds": {"x": 20.0, "y": 20.0, "width": 40.0, "height": 40.0}}},
            }})
        };
        let (dialogue, narration) = (
            "00000000-0000-0000-0000-000000000001",
            "00000000-0000-0000-0000-000000000002",
        );
        let (tanaka, unknown) = (
            "00000000-0000-0000-0000-000000000011",
            "00000000-0000-0000-0000-0000000000ff",
        );
        let mut ops = vec![
            json!({"op": "add_page", "id": "$p", "index": 0, "size": {"width": 400, "height": 400}}),
            json!({"op": "add_layer", "id": "$b1", "page": "$p", "index": 0, "layer": block("one")}),
            json!({"op": "add_layer", "id": "$b2", "page": "$p", "index": 1, "layer": block("ignored")}),
            json!({"op": "add_layer", "id": "$b3", "page": "$p", "index": 2, "layer": block("three")}),
            json!({"op": "add_layer", "id": "$b4", "page": "$p", "index": 3, "layer": block("four")}),
            json!({"op": "add_layer", "id": "$b5", "page": "$p", "index": 4, "layer": block("   ")}),
            json!({"op": "add_layer", "id": "$b6", "page": "$p", "index": 5, "layer": block("six")}),
        ];
        let attr = |layer: &str, key: &str, value: Value| json!({"op": "set_attribute", "layer": layer, "namespace": "story", "key": key, "value": value});
        ops.extend([
            attr("$b1", "type", json!(dialogue)),
            attr("$b1", "speakers", json!([tanaka])),
            attr("$b1", "context", json!("Tanaka runs into the room.")),
            attr("$b2", "type", json!(dialogue)),
            attr("$b2", "context", json!("ignored")),
            attr("$b2", "ignore_translation", json!(true)),
            attr("$b3", "type", json!(narration)),
            attr("$b3", "speakers", json!([unknown, tanaka])),
            attr("$b3", "context", json!("Later that evening.")),
            attr("$b5", "context", json!("A blank line")),
            attr("$b6", "context", json!("A door opens.")),
            attr("$b3", "pin", json!(1)),
            attr("$b1", "pin", json!(2)),
        ]);
        session.apply(Edit {
            label: "test".to_owned(),
            ops: serde_json::from_value(json!(ops))?,
        })?;
        let page_id = session.project().pages().next().context("a page")?.id;
        let shared = Arc::new(Mutex::new(session));
        let member = member_for(&shared, page_id);
        let target = langid!("en");
        let integrated = page(
            &member,
            false,
            &target,
            TranslationSchema::ContextIntegrated,
        )?
        .context("the integrated page")?;
        assert_eq!(integrated.texts, ["three", "one", "four", "six"]);
        assert_eq!(
            integrated.context.as_deref(),
            Some(indoc! {r#"
                Context notes (do not translate; use only as guidance):
                - 01: {"type":"Narration","speakers":["Tanaka"],"context":"Later that evening."}
                - 02: {"type":"Dialogue","speakers":["Tanaka"],"context":"Tanaka runs into the room."}
                - 04: {"context":"A door opens."}"#})
        );
        assert_eq!(
            integrated.glossary.as_deref(),
            Some(indoc! {r#"
                The project's text types and speakers mean:
                - Type "Dialogue": Spoken aloud.
                - Type "Narration": Caption text.
                - Speaker "Tanaka": A shopkeeper.
                Use these meanings only as guidance; do not translate or repeat them."#})
        );
        let legacy =
            page(&member, false, &target, TranslationSchema::Legacy)?.context("the legacy page")?;
        assert_eq!(legacy.texts, ["one", "three", "four", "six"]);
        assert_eq!(legacy.context, None);
        assert_eq!(legacy.glossary, None);
        let legacy_pinned = page(&member, false, &target, TranslationSchema::LegacyPinned)?
            .context("the legacy pinned page")?;
        assert_eq!(legacy_pinned.texts, ["three", "one", "four", "six"]);
        assert_eq!(legacy_pinned.context, None);
        assert_eq!(legacy_pinned.glossary, None);
        Ok(())
    }

    #[test]
    fn glossary_names_types_and_speakers_with_instructions() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let session = Session::create(dir.path().join("test.khr"), context_meta())?;
        assert_eq!(
            glossary(&session.project()).as_deref(),
            Some(indoc! {r#"
                The project's text types and speakers mean:
                - Type "Dialogue": Spoken aloud.
                - Type "Narration": Caption text.
                - Speaker "Tanaka": A shopkeeper.
                Use these meanings only as guidance; do not translate or repeat them."#})
        );
        Ok(())
    }

    #[test]
    fn the_default_types_are_in_the_glossary() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let session = Session::create(dir.path().join("test.khr"), Meta::default())?;
        let text = glossary(&session.project()).context("a glossary")?;
        assert!(text.contains(r#"- Type "Dialogue": A character speaking aloud."#));
        assert!(
            text.contains(r#"- Type "Monologue": A character's inner thoughts, not spoken aloud."#)
        );
        assert!(
            text.contains(
                r#"- Type "Narration": Narrator or caption text outside speech balloons."#
            )
        );
        assert!(
            text.contains(r#"- Type "Note": Author's note, editorial text, or translator's note."#)
        );
        Ok(())
    }

    #[test]
    fn a_project_without_tag_instructions_has_no_glossary() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let meta = Meta {
            types: vec![tag("00000000-0000-0000-0000-000000000001", "Dialogue", "")],
            speakers: vec![tag("00000000-0000-0000-0000-000000000011", "Tanaka", "")],
            ..Default::default()
        };
        let session = Session::create(dir.path().join("test.khr"), meta)?;
        assert_eq!(glossary(&session.project()), None);
        Ok(())
    }

    #[test]
    fn a_balloon_locked_while_translating_leaves_the_others_their_translation() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut session =
            Session::create(dir.path().join("test.khr"), koharu_scene::Meta::default())?;
        let block = |x: f64| {
            json!({"kind": "block", "source": {
                "content": "猫", "language": "ja",
                "frame": {"box": {"bounds": {"x": x, "y": 20.0, "width": 40.0, "height": 120.0}}},
            }})
        };
        session.apply(Edit {
            label: "test".to_owned(),
            ops: serde_json::from_value(json!([
                {"op": "add_page", "id": "$p", "index": 0, "size": {"width": 400, "height": 400}},
                {"op": "add_layer", "id": "$balloon", "page": "$p", "index": 0,
                    "layer": {"kind": "balloon", "outline": "M0 0 L200 0 L200 160 L0 160 Z"}},
                {"op": "add_layer", "page": "$p", "parent": "$balloon", "index": 0,
                    "layer": block(20.0)},
                {"op": "add_layer", "page": "$p", "index": 1, "layer": block(220.0)},
                // The lock comes on after the translator read the page.
                {"op": "update_layer", "layer": "$balloon", "patch": {"locked": true}},
            ]))?,
        })?;
        let project = session.project();
        let page = project.pages().next().context("a page")?.id;
        let translated = project
            .blocks(page)?
            .into_iter()
            .map(|(block, _)| Translated {
                block,
                source: langid!("ja"),
                text: "Cat".to_owned(),
                placed: Some(json!({})),
            })
            .collect();
        let ops = written(&project, translated, &TranslatorConfig::default());
        session.apply(Edit {
            label: "translate".to_owned(),
            ops,
        })?;
        let translations: Vec<Option<String>> = session
            .project()
            .blocks(page)?
            .into_iter()
            .map(|(_, block)| block.translation.as_ref().map(|text| text.content.text()))
            .collect();
        assert_eq!(translations, [None, Some("Cat".to_owned())]);
        Ok(())
    }

    #[test]
    fn pinned_blocks_lead_the_history() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut session =
            Session::create(dir.path().join("test.khr"), koharu_scene::Meta::default())?;
        let size = json!({"width": 400, "height": 400});
        let mut ops = vec![
            json!({"op": "add_page", "id": "$a", "index": 0, "size": size}),
            json!({"op": "add_page", "id": "$b", "index": 1, "size": size}),
        ];
        for n in 1..=6 {
            ops.push(
                json!({"op": "add_layer", "id": format!("$l{n}"), "page": "$a",
                "index": n - 1, "layer": {"kind": "block", "source": {
                    "content": n.to_string(), "language": "ja",
                    "frame": {"box": {"bounds":
                        {"x": 20.0, "y": 20.0, "width": 40.0, "height": 40.0}}},
                }}}),
            );
        }
        for (pin, n) in [3, 6, 5].into_iter().enumerate() {
            ops.push(json!({"op": "set_attribute", "layer": format!("$l{n}"),
                "namespace": "story", "key": "pin", "value": pin + 1}));
        }
        session.apply(Edit {
            label: "test".to_owned(),
            ops: serde_json::from_value(json!(ops))?,
        })?;
        let project = session.project();
        let pages: Vec<_> = project.pages().map(|page| page.id).collect();
        let translated = project
            .blocks(pages[0])?
            .into_iter()
            .map(|(id, block)| Translated {
                block: id,
                source: langid!("ja"),
                text: format!("t{}", block.source.content.text()),
                placed: Some(json!({})),
            })
            .collect();
        let config = TranslatorConfig::default();
        let ops = written(&project, translated, &config);
        session.apply(Edit {
            label: "translate".to_owned(),
            ops,
        })?;
        let project = session.project();
        let target = project.blocks(pages[0])?[0]
            .1
            .translation
            .as_ref()
            .context("a translation")?
            .language
            .clone();

        let history = conversation::history(
            &project,
            pages[1],
            &target,
            TranslationSchema::ContextIntegrated,
        );
        assert_eq!(history[0].texts, ["3", "6", "5", "1", "2", "4"]);
        assert_eq!(
            history[0].translations,
            ["t3", "t6", "t5", "t1", "t2", "t4"]
        );
        let legacy = conversation::history(&project, pages[1], &target, TranslationSchema::Legacy);
        assert_eq!(legacy[0].texts, ["1", "2", "3", "4", "5", "6"]);
        assert_eq!(legacy[0].translations, ["t1", "t2", "t3", "t4", "t5", "t6"]);
        let legacy_pinned =
            conversation::history(&project, pages[1], &target, TranslationSchema::LegacyPinned);
        assert_eq!(legacy_pinned[0].texts, ["3", "6", "5", "1", "2", "4"]);
        assert_eq!(
            legacy_pinned[0].translations,
            ["t3", "t6", "t5", "t1", "t2", "t4"]
        );

        // An ignored line leaves the history, though it was translated.
        let second = project.blocks(pages[0])?[1].0;
        session.apply(Edit {
            label: "ignore".to_owned(),
            ops: serde_json::from_value(json!([{"op": "set_attribute", "layer": second,
                "namespace": "story", "key": "ignore_translation", "value": true}]))?,
        })?;
        let history = conversation::history(
            &session.project(),
            pages[1],
            &target,
            TranslationSchema::ContextIntegrated,
        );
        assert_eq!(history[0].texts, ["3", "6", "5", "1", "4"]);
        let legacy = conversation::history(
            &session.project(),
            pages[1],
            &target,
            TranslationSchema::Legacy,
        );
        assert_eq!(legacy[0].texts, ["1", "3", "4", "5", "6"]);
        let legacy_pinned = conversation::history(
            &session.project(),
            pages[1],
            &target,
            TranslationSchema::LegacyPinned,
        );
        assert_eq!(legacy_pinned[0].texts, ["3", "6", "5", "1", "4"]);

        let shared = Arc::new(Mutex::new(session));
        let member = member_for(&shared, pages[0]);
        let integrated = page(
            &member,
            false,
            &target,
            TranslationSchema::ContextIntegrated,
        )?
        .context("the integrated page")?;
        assert_eq!(integrated.texts, ["3", "6", "5", "1", "4"]);
        let legacy =
            page(&member, false, &target, TranslationSchema::Legacy)?.context("the legacy page")?;
        assert_eq!(legacy.texts, ["1", "3", "4", "5", "6"]);
        assert_eq!(integrated.context, None);
        assert_eq!(legacy.context, None);
        let legacy_pinned = page(&member, false, &target, TranslationSchema::LegacyPinned)?
            .context("the legacy pinned page")?;
        assert_eq!(legacy_pinned.texts, ["3", "6", "5", "1", "4"]);
        assert_eq!(legacy_pinned.context, None);
        assert_eq!(legacy_pinned.glossary, None);
        Ok(())
    }

    #[test]
    fn a_language_cldr_doesnt_name_fails() {
        let language = LanguageIdentifier::try_from_str("xx").expect("a tag");
        assert!(name(&language).is_err());
    }

    #[test]
    fn instructions_follow_the_whole_template() {
        let template = system(&TranslatorConfig::default(), None).expect("English names it");
        let config = TranslatorConfig {
            instructions: indoc! {"

                シャーレはSchaleと訳す。

                敬称は残す。

            "}
            .to_owned(),
            ..Default::default()
        };
        assert_eq!(
            system(&config, None).expect("English names it"),
            formatdoc! {"
                {template}

                シャーレはSchaleと訳す。

                敬称は残す。",
                template = template,
            }
        );
    }

    #[test]
    fn context_integrated_prompt_adds_glossary_before_instructions() {
        let glossary = indoc! {r#"
            The project's text types and speakers mean:
            - Type "Dialogue": A character speaking aloud.
            Use these meanings only as guidance; do not translate or repeat them."#};
        let instructions = "Keep names as written.";
        let config = TranslatorConfig {
            instructions: instructions.to_owned(),
            ..Default::default()
        };
        let template = system(
            &TranslatorConfig {
                instructions: String::new(),
                ..Default::default()
            },
            None,
        )
        .expect("English names it");
        assert!(template.contains("one page's lines from a manga story"));
        assert!(template.contains(CONTEXT_NOTES));
        assert!(!template.contains("The project's text types"));
        let expected = formatdoc! {"
            {template}

            {glossary}

            {instructions}",
            template = template,
            glossary = glossary,
            instructions = instructions,
        };
        assert_eq!(
            system(&config, Some(glossary)).expect("English names it"),
            expected
        );
    }

    #[test]
    fn legacy_pinned_prompt_is_the_original_template() {
        let config = TranslatorConfig {
            schema: TranslationSchema::LegacyPinned,
            ..Default::default()
        };
        assert_eq!(
            system(&config, Some("glossary that legacy ignores")).expect("English names it"),
            system(
                &TranslatorConfig {
                    schema: TranslationSchema::Legacy,
                    ..Default::default()
                },
                Some("glossary that legacy ignores"),
            )
            .expect("English names it")
        );
    }

    #[test]
    fn legacy_prompt_is_the_original_template() {
        let config = TranslatorConfig {
            schema: TranslationSchema::Legacy,
            instructions: "Keep names as written.".to_owned(),
            ..Default::default()
        };
        let target = name(&langid!("en")).expect("English names it");
        let expected = formatdoc! {"
            Translate the manga text in each message into {target}. Each message is a page's texts as a JSON object, numbered in reading order: translate only the values, and never alter the structure or the keys. Output only the translated JSON, without any explanation.

            Keep names as written.",
            target = target,
        };
        assert_eq!(
            system(&config, Some("glossary that legacy ignores")).expect("English names it"),
            expected
        );
    }
}
