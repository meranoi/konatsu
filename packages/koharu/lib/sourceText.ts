import type { LayerId, Page, PageId, PlainText } from '@koharu/ipc/protocol'

import { inPinOrder, pinOf } from '@/lib/pins'

/** Each text on its own line, one that wraps joined into one, empty ones left out. */
export function sourceLines(sources: string[]): string {
  return sources
    .map((source) => source.replace(/\s*[\r\n]+\s*/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}

/** `texts`, which come in page and layer order, with each page's pinned ones moved to its front.
 * `pages` are those pages with their layers, which hold the pins. */
export function pinnedFirst(texts: PlainText[], pages: Page[]): PlainText[] {
  const pins = new Map<LayerId, number>()
  const collect = (layers: Page['layers']) => {
    for (const layer of layers) {
      const pin = pinOf(layer)
      if (pin !== null) pins.set(layer.id, pin)
      collect(layer.children ?? [])
    }
  }
  return pages.flatMap((page) => {
    collect(page.layers)
    return inPinOrder(
      texts.filter((text) => text.page === page.id),
      (text) => pins.get(text.layer) ?? null,
    )
  })
}

/** Every block's OCR text as CSV, in the order given. It starts with a byte order mark so Excel
 * reads it as UTF-8. */
export function sourceCsv(texts: PlainText[], pages: { id: PageId }[]): string {
  const numbers = new Map(pages.map((page, index) => [page.id, index + 1]))
  const rows = texts
    .flatMap(({ page, source }) => (source?.trim() ? [{ page: numbers.get(page), source }] : []))
    .map(({ page, source }, index) => `${index + 1},${page},"${source.replaceAll('"', '""')}"`)
  return `\uFEFF${['order,page,source', ...rows].join('\r\n')}\r\n`
}
