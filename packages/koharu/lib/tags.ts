/** A text's Story tab tags: its type and speakers, kept as attributes of its layer; the pipeline
 * reads them by these names. */
import { commands, type LayerId, type StoryTag, type StoryTagId } from '@koharu/ipc/protocol'

const NAMESPACE = 'story'

type Attributed = { attributes?: Record<string, Record<string, unknown>> }

/** The type `layer` picked, or null while it has none. */
export function typeOf(layer: Attributed): StoryTagId | null {
  const id = layer.attributes?.[NAMESPACE]?.type
  return typeof id === 'string' ? id : null
}

/** The speakers `layer` names, in the order they were picked. */
export function speakerIdsOf(layer: Attributed): StoryTagId[] {
  const ids = layer.attributes?.[NAMESPACE]?.speakers
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
}

/** Sets `layer`'s type, or clears it when null, as one undo step. */
export function setType(layer: LayerId, type: StoryTagId | null) {
  return commands.edit({
    label: 'set_type',
    ops: [{ op: 'set_attribute', layer, namespace: NAMESPACE, key: 'type', value: type }],
  })
}

/** Writes `layer`'s speakers, or removes them when empty, as one undo step. */
export function setSpeakers(layer: LayerId, speakers: StoryTagId[]) {
  return commands.edit({
    label: 'set_speakers',
    ops: [
      {
        op: 'set_attribute',
        layer,
        namespace: NAMESPACE,
        key: 'speakers',
        value: speakers.length ? speakers : null,
      },
    ],
  })
}

/** Sets `layers`' type, or clears it when null, as one undo step. */
export function setTypes(layers: LayerId[], type: StoryTagId | null) {
  return commands.edit({
    label: 'set_type',
    ops: layers.map((layer) => ({
      op: 'set_attribute',
      layer,
      namespace: NAMESPACE,
      key: 'type',
      value: type,
    })),
  })
}

/** Writes each layer's speakers, or removes them when empty, as one undo step. */
export function setSpeakerLists(entries: { layer: LayerId; speakers: StoryTagId[] }[]) {
  return commands.edit({
    label: 'set_speakers',
    ops: entries.map(({ layer, speakers }) => ({
      op: 'set_attribute',
      layer,
      namespace: NAMESPACE,
      key: 'speakers',
      value: speakers.length ? speakers : null,
    })),
  })
}

/** Replaces the project's types with types, as one undo step. */
export function saveTypes(types: StoryTag[]) {
  return commands.edit({
    label: 'save_types',
    ops: [{ op: 'update_meta', patch: { types } }],
  })
}

/** Replaces the project's speakers with speakers, as one undo step. */
export function saveSpeakers(speakers: StoryTag[]) {
  return commands.edit({
    label: 'save_speakers',
    ops: [{ op: 'update_meta', patch: { speakers } }],
  })
}
