/** The Story tab's pinned texts: a queue per page, kept as an attribute of each text's layer, its
 * value the place in the queue. The layer order, which the canvas and translation read, is left
 * alone. */
import { commands, type LayerId, type Value } from '@koharu/ipc/protocol'

const NAMESPACE = 'story'
const KEY = 'pin'

type Attributed = { attributes?: Record<string, Record<string, unknown>> }

/** `layer`'s place in the queue, or null while it isn't pinned. */
export function pinOf(layer: Attributed): number | null {
  const pin = layer.attributes?.[NAMESPACE]?.[KEY]
  return typeof pin === 'number' ? pin : null
}

/** The place for the text at `from` once it's moved to `to`: between its new neighbors, so no
 * other text is written, a locked one included. */
export function movedPin(pins: number[], from: number, to: number): number {
  const others = pins.filter((_, index) => index !== from)
  const before = others[to - 1]
  const after = others[to]
  if (before === undefined) return (after ?? 1) - 1
  return after === undefined ? before + 1 : (before + after) / 2
}

/** Pins `layer` at `pin`, or unpins it, as one undo step. */
export function setPin(
  layer: LayerId,
  pin: number | null,
  label = pin === null ? 'unpin_text' : 'pin_text',
) {
  const value: Value | null = pin
  return commands.edit({
    label,
    ops: [{ op: 'set_attribute', layer, namespace: NAMESPACE, key: KEY, value }],
  })
}

/** Pins or unpins `entries` at once, as one undo step. */
export function setPins(
  entries: { layer: LayerId; pin: number | null }[],
  label = entries.some((entry) => entry.pin !== null) ? 'pin_text' : 'unpin_text',
) {
  return commands.edit({
    label,
    ops: entries.map(({ layer, pin }) => {
      const value: Value | null = pin
      return { op: 'set_attribute', layer, namespace: NAMESPACE, key: KEY, value }
    }),
  })
}

/** `texts` with the pinned ones first, in their queue's order, and the rest as they were. */
export function inPinOrder<T>(texts: T[], pin: (text: T) => number | null): T[] {
  // Sorting is stable, and unpinned texts compare equal to each other.
  return [...texts].sort((a, b) => (pin(a) ?? Infinity) - (pin(b) ?? Infinity) || 0)
}
