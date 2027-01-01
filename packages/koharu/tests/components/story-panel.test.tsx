import { QueryClientProvider } from '@tanstack/react-query'
import { invoke } from '@tauri-apps/api/core'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { StoryPanel } from '@/components/editor/StoryPanel'
import { pagesKey, projectKey, queryClient, type ProjectView } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import type { Layer, PageSummary, StoryTag } from '@koharu/ipc/protocol'

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {},
  invoke: vi.fn(),
}))

/** The last `edit` command sent to the desktop. */
function lastEdit(): { label: string; ops: unknown[] } | undefined {
  const call = vi
    .mocked(invoke)
    .mock.calls.filter(([command]) => command === 'edit')
    .at(-1)
  const args = call?.[1] as Record<string, unknown> | undefined
  return args?.edit as { label: string; ops: unknown[] } | undefined
}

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

  it('selects a text from anywhere in its row, and toggles and ranges with Ctrl and Shift', () => {
    const block = (id: string, pin?: number): Layer => ({
      id,
      name: id,
      visible: true,
      locked: false,
      opacity: 1,
      blend: 'normal',
      attributes: pin === undefined ? {} : { story: { pin } },
      kind: 'block',
      source: { content: [{ insert: id }] },
    })
    const blocks = [block('b1'), block('b2'), block('b3', 1)]
    const page = { id: 'p1', size: { width: 100, height: 100 }, background: null, layers: blocks }
    queryClient.setQueryData(projectKey, project(['p1']))
    queryClient.setQueryData([...pagesKey, 'p1'], { page, story: ['b1', 'b2', 'b3'] })
    render(
      <QueryClientProvider client={queryClient}>
        <StoryPanel />
      </QueryClientProvider>,
    )
    const row = (id: string) => screen.getByRole('textbox', { name: `${id} source text` })

    fireEvent.pointerDown(row('b1'), { button: 0 })
    expect(useKoharuStore.getState().selectedLayers).toEqual(['b1'])

    fireEvent.pointerDown(row('b2'), { button: 0, ctrlKey: true })
    expect(useKoharuStore.getState().selectedLayers).toEqual(['b1', 'b2'])

    fireEvent.pointerDown(row('b1'), { button: 0, ctrlKey: true })
    expect(useKoharuStore.getState().selectedLayers).toEqual(['b2'])

    // The pinned text leads the list, so the span from it to the last one is every text.
    fireEvent.pointerDown(row('b3'), { button: 0 })
    expect(useKoharuStore.getState().selectedLayers).toEqual(['b3'])
    fireEvent.pointerDown(row('b2'), { button: 0, shiftKey: true })
    expect(useKoharuStore.getState().selectedLayers).toEqual(['b3', 'b1', 'b2'])
  })

  it('leaves the reading number and the row controls out of selection', () => {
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

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Copy Source Text' }), { button: 0 })
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Mark' }), { button: 0 })
    expect(useKoharuStore.getState().selectedLayers).toEqual([])
  })

  it('pins the selected texts together in layer order, unpinning those already pinned', async () => {
    const block = (id: string, pin?: number): Layer => ({
      id,
      name: id,
      visible: true,
      locked: false,
      opacity: 1,
      blend: 'normal',
      attributes: pin === undefined ? {} : { story: { pin } },
      kind: 'block',
      source: { content: [{ insert: id }] },
    })
    const blocks = [block('b1'), block('b2'), block('b3', 1)]
    const page = { id: 'p1', size: { width: 100, height: 100 }, background: null, layers: blocks }
    queryClient.setQueryData(projectKey, project(['p1']))
    queryClient.setQueryData([...pagesKey, 'p1'], { page, story: ['b1', 'b2', 'b3'] })
    render(
      <QueryClientProvider client={queryClient}>
        <StoryPanel />
      </QueryClientProvider>,
    )
    const row = (id: string) => screen.getByRole('textbox', { name: `${id} source text` })
    fireEvent.pointerDown(row('b1'), { button: 0 })
    fireEvent.pointerDown(row('b3'), { button: 0, ctrlKey: true })
    fireEvent.click(
      within(row('b1').closest('[data-selected]') as HTMLElement).getByRole('button', {
        name: 'Pin to top',
      }),
    )
    await waitFor(() => expect(lastEdit()).toBeDefined())
    expect(lastEdit()?.ops).toEqual([
      { op: 'set_attribute', layer: 'b1', namespace: 'story', key: 'pin', value: 2 },
      { op: 'set_attribute', layer: 'b3', namespace: 'story', key: 'pin', value: null },
    ])
  })

  it('marks every selected block at once, showing a mark only some share as mixed', async () => {
    const block = (id: string, ignore: boolean): Layer => ({
      id,
      name: id,
      visible: true,
      locked: false,
      opacity: 1,
      blend: 'normal',
      attributes: ignore ? { story: { ignore_translation: true } } : {},
      kind: 'block',
      source: { content: [{ insert: id }] },
    })
    const blocks = [block('b1', true), block('b2', false)]
    const page = { id: 'p1', size: { width: 100, height: 100 }, background: null, layers: blocks }
    queryClient.setQueryData(projectKey, project(['p1']))
    queryClient.setQueryData([...pagesKey, 'p1'], { page, story: ['b1', 'b2'] })
    render(
      <QueryClientProvider client={queryClient}>
        <StoryPanel />
      </QueryClientProvider>,
    )
    const row = (id: string) => screen.getByRole('textbox', { name: `${id} source text` })

    fireEvent.pointerDown(row('b1'), { button: 0 })
    fireEvent.pointerDown(row('b2'), { button: 0, ctrlKey: true })
    fireEvent.click(
      within(row('b2').closest('[data-selected]') as HTMLElement).getByRole('button', {
        name: 'Mark',
      }),
    )
    const box = await screen.findByRole('checkbox', { name: 'Ignore on Translation' })
    expect(box).toHaveAttribute('aria-checked', 'mixed')

    fireEvent.click(box)
    await waitFor(() => expect(lastEdit()).toBeDefined())
    expect(lastEdit()?.ops).toEqual([
      {
        op: 'set_attribute',
        layer: 'b1',
        namespace: 'story',
        key: 'ignore_translation',
        value: true,
      },
      {
        op: 'set_attribute',
        layer: 'b2',
        namespace: 'story',
        key: 'ignore_translation',
        value: true,
      },
    ])
  })

  it('sets type and speakers on every selected block at once', async () => {
    const tag = (id: string, name: string): StoryTag => ({
      id,
      name,
      background: [1, 1, 1, 1],
      color: [0, 0, 0, 1],
      instruction: '',
    })
    const types = [tag('t1', 'Dialogue'), tag('t2', 'Narration')]
    const speakers = [tag('s1', 'Tanaka')]
    const block = (id: string, story: Record<string, unknown>): Layer => ({
      id,
      name: id,
      visible: true,
      locked: false,
      opacity: 1,
      blend: 'normal',
      attributes: { story },
      kind: 'block',
      source: { content: [{ insert: id }] },
    })
    const blocks = [block('b1', { type: 't1', speakers: ['s1'] }), block('b2', {})]
    const page = { id: 'p1', size: { width: 100, height: 100 }, background: null, layers: blocks }
    queryClient.setQueryData(projectKey, { ...project(['p1']), meta: { types, speakers } })
    queryClient.setQueryData([...pagesKey, 'p1'], { page, story: ['b1', 'b2'] })
    render(
      <QueryClientProvider client={queryClient}>
        <StoryPanel />
      </QueryClientProvider>,
    )
    const row = (id: string) => screen.getByRole('textbox', { name: `${id} source text` })

    fireEvent.pointerDown(row('b1'), { button: 0 })
    fireEvent.pointerDown(row('b2'), { button: 0, ctrlKey: true })
    fireEvent.click(
      within(row('b1').closest('[data-selected]') as HTMLElement).getByRole('button', {
        name: 'Dialogue',
      }),
    )
    const popup = await waitFor(() => {
      const element = document.querySelector('[data-slot=popover-content]')
      expect(element).not.toBeNull()
      return element as HTMLElement
    })

    fireEvent.click(within(popup).getByRole('button', { name: 'Dialogue' }))
    await waitFor(() => expect(lastEdit()).toBeDefined())
    expect(lastEdit()?.ops).toEqual([
      { op: 'set_attribute', layer: 'b1', namespace: 'story', key: 'type', value: 't1' },
      { op: 'set_attribute', layer: 'b2', namespace: 'story', key: 'type', value: 't1' },
    ])

    fireEvent.click(within(popup).getByRole('button', { name: 'Tanaka' }))
    await waitFor(() =>
      expect(lastEdit()?.ops).toEqual([
        { op: 'set_attribute', layer: 'b1', namespace: 'story', key: 'speakers', value: ['s1'] },
        { op: 'set_attribute', layer: 'b2', namespace: 'story', key: 'speakers', value: ['s1'] },
      ]),
    )
  })
})
