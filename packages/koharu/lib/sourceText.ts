import type { PageId, PlainText } from '@koharu/ipc/protocol'

/** Each text on its own line, one that wraps joined into one, empty ones left out. */
export function sourceLines(sources: string[]): string {
  return sources
    .map((source) => source.replace(/\s*[\r\n]+\s*/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}

/** Every block's OCR text as CSV, in page and reading order. It starts with a byte order mark so
 * Excel reads it as UTF-8. */
export function sourceCsv(texts: PlainText[], pages: { id: PageId }[]): string {
  const numbers = new Map(pages.map((page, index) => [page.id, index + 1]))
  const rows = texts
    .flatMap(({ page, source }) => (source?.trim() ? [{ page: numbers.get(page), source }] : []))
    .map(({ page, source }, index) => `${index + 1},${page},"${source.replaceAll('"', '""')}"`)
  return `\uFEFF${['order,page,source', ...rows].join('\r\n')}\r\n`
}
