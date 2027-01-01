/** What a text's line leaves out, kept as attributes of its layer; the pipeline reads them by
 * these names. */
import { commands, type LayerId } from '@koharu/ipc/protocol'

export type Mark = 'ignore_inpaint' | 'ignore_translation' | 'hide_translation'

export function marked(
  layer: { attributes?: Record<string, Record<string, unknown>> },
  mark: Mark,
): boolean {
  return layer.attributes?.story?.[mark] === true
}

/** Ticks or clears `mark` on `layer`, as one undo step. */
export function setMark(layer: LayerId, mark: Mark, on: boolean) {
  return commands.edit({
    label: 'set_mark',
    ops: [{ op: 'set_attribute', layer, namespace: 'story', key: mark, value: on || null }],
  })
}

/** Ticks or clears `mark` on every layer in `layers`, as one undo step. */
export function setMarks(layers: LayerId[], mark: Mark, on: boolean) {
  return commands.edit({
    label: 'set_mark',
    ops: layers.map((layer) => ({
      op: 'set_attribute',
      layer,
      namespace: 'story',
      key: mark,
      value: on || null,
    })),
  })
}
