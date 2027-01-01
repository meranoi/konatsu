//! `[pipeline]`: each stage's section, with its model and that model's
//! options, each defined by its stage. The app passes the section to
//! `Pipeline::new` and `set_config`, and a request may bring its own. An
//! invalid section fails to parse.

use serde::{Deserialize, Serialize};

use crate::{DetectorConfig, InpainterConfig, RecognizerConfig, TranslatorConfig};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
#[derive(specta::Type)]
pub struct PipelineConfig {
    pub detector: DetectorConfig,
    pub recognizer: RecognizerConfig,
    pub inpainter: InpainterConfig,
    pub translator: TranslatorConfig,
}

impl koharu_config::Section for PipelineConfig {
    const NAME: &'static str = "pipeline";
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_invalid_section_fails_to_parse() {
        let parse = |section: serde_json::Value| serde_json::from_value::<PipelineConfig>(section);
        let detector = |text| serde_json::json!({"detector": {"thresholds": {"text": text}}});
        assert!(parse(detector(0.3)).is_ok());
        assert!(parse(detector(1.5)).is_err());
        assert!(parse(serde_json::json!({"translator": {"target": "xx"}})).is_err());
    }

    #[test]
    fn a_translation_schema_defaults_to_context_integrated() {
        let parse = |schema: &str| {
            serde_json::from_value::<PipelineConfig>(
                serde_json::json!({"translator": {"schema": schema}}),
            )
        };
        assert_eq!(
            PipelineConfig::default().translator.schema,
            crate::TranslationSchema::ContextIntegrated
        );
        let missing =
            serde_json::from_value::<PipelineConfig>(serde_json::json!({"translator": {}}))
                .expect("a missing schema defaults");
        assert_eq!(
            missing.translator.schema,
            crate::TranslationSchema::ContextIntegrated
        );
        assert_eq!(
            parse("context_integrated")
                .expect("context-integrated parses")
                .translator
                .schema,
            crate::TranslationSchema::ContextIntegrated
        );
        assert_eq!(
            parse("legacy").expect("legacy parses").translator.schema,
            crate::TranslationSchema::Legacy
        );
        assert_eq!(
            parse("legacy_pinned")
                .expect("legacy pinned parses")
                .translator
                .schema,
            crate::TranslationSchema::LegacyPinned
        );
        assert!(parse("unknown").is_err());
    }
}
