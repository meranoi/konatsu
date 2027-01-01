import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { StoryPanel } from '@/components/editor/StoryPanel'
import { pagesKey, projectKey, queryClient, type ProjectView } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import type { Layer, PageSummary } from '@koharu/ipc/protocol'

function summary(id: string): PageSummary {
  return { id, size: { width: 100, height: 100 }, background: null, texts: 0, translated: 0 }
}

function project(ids: string[]): ProjectView {
  return {
    name: 'Book',
    page: ids[0] ?? null,
    pages: ids.map(summary),
    history: { steps: [], current: 0 },
    meta: {},
    revisions: {},
  }
}

function show(ids: string[]) {
  queryClient.setQueryData(projectKey, project(ids))
  for (const id of ids) {
    queryClient.setQueryData([...pagesKey, id], {
      page: { id, size: { width: 100, height: 100 }, background: null, layers: [] },
      story: [],
    })
  }
}

function Panel({ ids }: { ids: string[] }) {
  show(ids)
  return <StoryPanel />
}

describe('StoryPanel', () => {
  it('stays up when a focused page is removed', () => {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <Panel ids={['p1', 'p2', 'p3']} />
      </QueryClientProvider>,
    )

    fireEvent.focus(screen.getByRole('button', { name: 'Page 3' }))
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <Panel ids={['p1', 'p2']} />
      </QueryClientProvider>,
    )

    expect(screen.getByRole('button', { name: 'Page 1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Page 2' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Page 3' })).not.toBeInTheDocument()
  })

  it('does not select a text when focusing a control in its row', () => {
    const block: Layer = {
      id: 'b1',
      name: 'b1',
      visible: true,
      locked: false,
      opacity: 1,
      blend: 'normal',
      attributes: {},
      kind: 'block',
      source: { content: [{ insert: 'Hi' }] },
    }
    const page = { id: 'p1', size: { width: 100, height: 100 }, background: null, layers: [block] }
    queryClient.setQueryData(projectKey, project(['p1']))
    queryClient.setQueryData([...pagesKey, 'p1'], { page, story: ['b1'] })
    render(
      <QueryClientProvider client={queryClient}>
        <StoryPanel />
      </QueryClientProvider>,
    )

    fireEvent.focus(screen.getByRole('button', { name: 'Mark' }))
    expect(useKoharuStore.getState().selectedLayers).toEqual([])

    fireEvent.focus(screen.getByRole('textbox', { name: 'Hi source text' }))
    expect(useKoharuStore.getState().selectedLayers).toEqual(['b1'])
  })
})
