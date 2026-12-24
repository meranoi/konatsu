/** A text's action context: what's happening in the picture as it's said. It's kept as an
 * attribute of the text's layer. */
import { commands, type LayerId } from '@koharu/ipc/protocol'

export function contextOf(layer: { attributes?: Record<string, Record<string, unknown>> }): string {
  const context = layer.attributes?.story?.context
  return typeof context === 'string' ? context : ''
}

/** Writes `layer`'s context, or removes it when null, as one undo step. */
export function setContext(layer: LayerId, context: string | null) {
  return commands.edit({
    label: 'set_context',
    ops: [{ op: 'set_attribute', layer, namespace: 'story', key: 'context', value: context }],
  })
}
