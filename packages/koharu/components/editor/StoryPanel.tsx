'use client'

import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useMutation } from '@tanstack/react-query'
import { defaultRangeExtractor, observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { Check, Copy, GripVertical, Languages, MoreHorizontal, Pin, PinOff } from 'lucide-react'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'

import { CommitTextarea } from '@/components/controls/CommitTextarea'
import { ReadingNumber } from '@/components/controls/ReadingNumber'
import { ContextRow } from '@/components/editor/ContextRow'
import { FindPanel } from '@/components/editor/FindPanel'
import { contextOf } from '@/lib/context'
import {
  findLayer,
  isBlockLayer,
  isLockedLayer,
  isTextLayer,
  plainText,
  type BlockLayer,
  type TextLayer,
} from '@/lib/document'
import { useFind } from '@/lib/find'
import { marked } from '@/lib/marks'
import { movedPin, pinOf, setPin, setPins } from '@/lib/pins'
import { send, showPage, usePageStory, useProject } from '@/lib/queries'
import { deleteLayers, setSourceText, setText } from '@/lib/scene'
import { sourceLines } from '@/lib/sourceText'
import { useKoharuStore } from '@/lib/store'
import { speakerIdsOf, typeOf } from '@/lib/tags'
import { commands, type LayerId, type PageId, type StoryTag } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@koharu/ui/components/dropdown-menu'
import { ScrollArea } from '@koharu/ui/components/scroll-area'
import { Tooltip, TooltipContent, TooltipTrigger } from '@koharu/ui/components/tooltip'
import { cn } from '@koharu/ui/lib/utils'

/** Every page's texts in page order, each page's in the scene's reading order, as Clip Studio
 * Paint EX's Story Editor shows a work's text: a block's source and translation, and a text
 * layer's text, the hidden ones left out, each numbered as the canvas numbers it while Story shows.
 * A page's texts load as the list reaches them. Editing a field edits its layer; focusing it
 * selects the layer, showing its page first when the canvas shows another, as the page rail does.
 * Scrolling only browses: the list scrolls to the page the canvas shows when that changes, unless
 * the change came from the list itself, and to a text the canvas, Layers, or Find selects. Find
 * shows above it when it's asked for, and what it finds in place of it. */
export function StoryPanel() {
  const { t } = useTranslation()
  const project = useProject().data
  const types = project?.meta?.types ?? []
  const speakers = project?.meta?.speakers ?? []
  const pages = project?.pages ?? []
  const shown = project?.page ?? null
  const finding = useFind((state) => state.opened > 0)
  const searching = useFind((state) => state.opened > 0 && state.find !== '')
  const list = useRef<HTMLDivElement>(null)
  // The page holding the focused field, kept mounted while it scrolls away, so an edit in
  // progress, or a composition, isn't lost with its field.
  const [focused, setFocused] = useState<PageId | null>(null)
  const focusedIndex = pages.findIndex((page) => page.id === focused)
  const virtualizer = useVirtualizer({
    count: pages.length,
    getScrollElement: () => list.current,
    getItemKey: (index) => pages[index]?.id ?? index,
    estimateSize: () => 160,
    overscan: 2,
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range)
      return focusedIndex < 0 || indexes.includes(focusedIndex)
        ? indexes
        : [...indexes, focusedIndex].sort((a, b) => a - b)
    },
    initialRect: { width: 280, height: 600 },
    observeElementRect: (instance, callback) =>
      observeElementRect(instance, (rect) =>
        callback({ width: rect.width || 280, height: rect.height || 600 }),
      ),
  })

  const shownIndex = pages.findIndex((page) => page.id === shown)
  useEffect(() => {
    if (shownIndex < 0 || list.current?.contains(document.activeElement)) return
    virtualizer.scrollToIndex(shownIndex, { align: 'start' })
  }, [shownIndex, virtualizer])

  // The selected text moves as its page and those before it load and are measured, each a render
  // of this list, so it's kept in view until the user scrolls.
  const selected = useKoharuStore((state) => state.selectedLayers)
  const following = useRef(true)
  useLayoutEffect(() => {
    following.current = true
  }, [selected])
  useLayoutEffect(() => {
    if (!following.current) return
    const text = list.current?.querySelector('[data-selected=true]')
    if (text && !text.contains(document.activeElement)) text.scrollIntoView({ block: 'nearest' })
  })

  if (pages.length === 0) {
    return (
      <p className='px-4 py-8 text-center text-[10px] leading-4 text-muted-foreground'>
        {t('inspector.selectPage')}
      </p>
    )
  }
  return (
    <>
      {finding && <FindPanel />}
      {!searching && (
        <ScrollArea
          className='min-h-0 flex-1'
          viewportClassName='p-1'
          viewportRef={list}
          onWheel={() => {
            following.current = false
          }}
          onPointerDown={() => {
            following.current = false
          }}
        >
          <div className='relative w-full' style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const page = pages[item.index]
              if (!page) return null
              return (
                <div
                  key={item.key}
                  className='absolute top-0 left-0 w-full'
                  style={{ transform: `translateY(${item.start}px)` }}
                  onFocus={() => setFocused(page.id)}
                  onBlur={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null)
                  }}
                >
                  <StoryPage
                    page={page.id}
                    number={item.index + 1}
                    shown={page.id === shown}
                    measure={virtualizer.measureElement}
                    types={types}
                    speakers={speakers}
                  />
                </div>
              )
            })}
          </div>
        </ScrollArea>
      )}
    </>
  )
}

/** A page's heading, which shows the page, and its texts, read when the list first reaches it. */
function StoryPage({
  page,
  number,
  shown,
  measure,
  types,
  speakers,
}: {
  page: PageId
  number: number
  shown: boolean
  measure: (node: Element | null) => void
  types: StoryTag[]
  speakers: StoryTag[]
}) {
  const { t } = useTranslation()
  const data = usePageStory(page).data
  const show = useMutation({ mutationFn: showPage })
  // The scene's order, each text found in the page as it shows; one the page doesn't have yet,
  // between the two reads of a change, waits for the next.
  const texts = useMemo(
    () =>
      data
        ? data.story.flatMap((id) => {
            const placed = findLayer(data.page.layers, id)
            return placed && (isBlockLayer(placed.layer) || isTextLayer(placed.layer))
              ? [{ layer: placed.layer, locked: isLockedLayer(placed) }]
              : []
          })
        : [],
    [data],
  )

  const copy = useMutation({
    mutationFn: (text: string) => navigator.clipboard.writeText(text),
    onSuccess: () => setTimeout(() => copy.reset(), 1500),
  })

  // Pinned texts lead the page in their queue's order. Each keeps the number the canvas gives it,
  // which is its place in the layer order.
  const numbered = texts.map((text, index) => ({
    ...text,
    number: index + 1,
    pin: pinOf(text.layer),
  }))
  const pinned = numbered
    .filter((text) => text.pin !== null)
    .sort((a, b) => (a.pin ?? 0) - (b.pin ?? 0))
  const rest = numbered.filter((text) => text.pin === null)
  // Copied in the order listed: the pinned queue, then the rest.
  const source = sourceLines(
    [...pinned, ...rest].flatMap(({ layer }) =>
      isBlockLayer(layer) ? [plainText(layer.source)] : [],
    ),
  )
  const pins = pinned.map((text) => text.pin ?? 0)
  const nextPin = pins.length ? Math.max(...pins) + 1 : 1

  // The order the list shows the page's texts: the pinned queue, then the rest.
  const order = [...pinned, ...rest].map((text) => text.layer.id)
  const anchor = useRef<LayerId | null>(null)
  /** Selects `layer` as Layers does: a plain press selects it alone, Ctrl/Cmd toggles it, and
   * Shift selects the span from the anchor in the list's order. A text on a page the canvas
   * doesn't show is selected once that page shows, as focusing its field does. */
  const selectText = (layer: LayerId, additive: boolean, range: boolean) => {
    const { selectedLayers, selectLayers } = useKoharuStore.getState()
    if (range && anchor.current) {
      const from = order.indexOf(anchor.current)
      const to = order.indexOf(layer)
      if (from >= 0 && to >= 0) {
        const span = order.slice(Math.min(from, to), Math.max(from, to) + 1)
        selectLayers(additive ? [...selectedLayers, ...span] : span)
        return
      }
    }
    if (additive) {
      anchor.current = layer
      selectLayers(
        selectedLayers.includes(layer)
          ? selectedLayers.filter((id) => id !== layer)
          : [...selectedLayers, layer],
      )
      return
    }
    anchor.current = layer
    if (shown) {
      if (!(selectedLayers.length === 1 && selectedLayers[0] === layer)) selectLayers([layer])
      return
    }
    show.mutate(page, { onSuccess: () => selectLayers([layer]) })
  }

  /** Pins or unpins the selected texts of this page together, in their layer order, the
   * already-pinned ones unpinned instead; one text alone pins or unpins just it. */
  const pinText = (layer: LayerId, pin: number | null) => {
    const { selectedLayers } = useKoharuStore.getState()
    const chosen = numbered.filter((text) => selectedLayers.includes(text.layer.id))
    if (selectedLayers.includes(layer) && chosen.length > 1) {
      let next = nextPin
      send(
        setPins,
        chosen.map((text) => ({
          layer: text.layer.id,
          pin: text.pin === null ? next++ : null,
        })),
      )
      return
    }
    send(setPin, layer.id, pin === null ? nextPin : null)
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const renderText = (
    { layer, locked, number, pin }: (typeof numbered)[number],
    handle?: ReactNode,
  ) => (
    <StoryText
      key={layer.id}
      shown={shown}
      number={number}
      layer={layer}
      locked={locked}
      pinned={pin !== null}
      pinNumber={
        pin === null ? undefined : pinned.findIndex((text) => text.layer.id === layer.id) + 1
      }
      onPin={() => pinText(layer.id, pin)}
      onSelect={(additive, range) => selectText(layer.id, additive, range)}
      texts={texts}
      types={types}
      speakers={speakers}
      handle={handle}
    />
  )

  // Measured once its texts are in, so their height is the page's first measurement, which the
  // list makes up for above the fold whichever way it scrolls; a page measured again as it grows
  // isn't while scrolling up, and would push the list down.
  return (
    <section ref={data ? measure : undefined} data-index={number - 1} className='grid gap-1 pb-3'>
      <h3 data-shown={shown} className='flex items-center justify-between pt-1'>
        <Button
          type='button'
          variant='ghost'
          size='xs'
          className='h-5 px-1 text-[10px] font-semibold text-muted-foreground hover:bg-primary/10 hover:text-foreground in-data-[shown=true]:text-primary'
          onClick={() => {
            if (!shown) show.mutate(page)
          }}
        >
          {t('navigator.pageNumber', { number })}
        </Button>
        <Button
          type='button'
          variant='ghost'
          size='icon-xs'
          className='size-5 text-muted-foreground'
          aria-label={t('story.copyPageSource')}
          title={t('story.copyPageSource')}
          disabled={!source}
          onClick={() => copy.mutate(source)}
        >
          {copy.isSuccess ? <Check className='size-3' /> : <Copy className='size-3' />}
        </Button>
      </h3>
      {pinned.length > 0 && (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={({ active, over }) => {
            const from = pinned.findIndex((text) => text.layer.id === active.id)
            const to = pinned.findIndex((text) => text.layer.id === over?.id)
            const moved = pinned[from]
            if (!moved || to < 0 || from === to) return
            send(setPin, moved.layer.id, movedPin(pins, from, to), 'move_pin')
          }}
        >
          <SortableContext
            items={pinned.map((text) => text.layer.id)}
            strategy={verticalListSortingStrategy}
          >
            <div className='grid gap-1 border-b border-emerald-500/40 pb-1'>
              {pinned.map((text) => (
                <PinnedText key={text.layer.id} id={text.layer.id}>
                  {(handle) => renderText(text, handle)}
                </PinnedText>
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}
      {rest.map((text) => renderText(text))}
      {data && texts.length === 0 && (
        <p className='px-1 text-[10px] leading-4 text-muted-foreground'>{t('story.noText')}</p>
      )}
    </section>
  )
}

/** A pinned text, dragged by the handle it gives `children` to move it in the queue. */
function PinnedText({
  id,
  children,
}: {
  id: LayerId
  children: (handle: ReactNode) => ReactNode
}) {
  const { t } = useTranslation()
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition } =
    useSortable({ id })
  const handle: ComponentProps<'button'> = { ...attributes, ...listeners }
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className='relative'
    >
      {children(
        <button
          type='button'
          ref={setActivatorNodeRef}
          {...handle}
          aria-label={t('story.movePin')}
          title={t('story.movePin')}
          className='flex size-5 cursor-grab touch-none items-center justify-center text-muted-foreground'
        >
          <GripVertical className='size-3' />
        </button>,
      )}
    </div>
  )
}

/** A text's number and fields, highlighted while its layer, or one of a block's parts, is
 * selected. Under its number, while the pointer is on it or it's selected, a block shows a button
 * that translates it alone, and every text a menu that deletes it, and reads or cleans up a block
 * alone. */
function StoryText({
  shown,
  number,
  layer,
  locked,
  pinned,
  pinNumber,
  onPin,
  onSelect,
  texts,
  types,
  speakers,
  handle,
}: {
  /** Its page is the one the canvas shows. */
  shown: boolean
  number: number
  layer: BlockLayer | TextLayer
  locked: boolean
  pinned: boolean
  /** A pinned text's place in the queue, from 1. */
  pinNumber?: number
  onPin: () => void
  /** A press on the row: Ctrl/Cmd toggles it, Shift extends from the anchor. */
  onSelect: (additive: boolean, range: boolean) => void
  /** Every text of its page, for the edits the selection shares. */
  texts: { layer: BlockLayer | TextLayer; locked: boolean }[]
  types: StoryTag[]
  speakers: StoryTag[]
  /** What drags a pinned text. */
  handle?: ReactNode
}) {
  const { t } = useTranslation()
  const copy = useMutation({
    mutationFn: (text: string) => navigator.clipboard.writeText(text),
    onSuccess: () => setTimeout(() => copy.reset(), 1500),
  })
  const badge = (
    <ReadingNumber
      number={number}
      sfx={isBlockLayer(layer) && layer.role === 'sfx'}
      pin={pinNumber}
    />
  )
  const ids = isBlockLayer(layer)
    ? [layer.id, layer.cleanup?.id, layer.mask?.id].filter((id): id is LayerId => id !== undefined)
    : [layer.id]
  const selectedLayers = useKoharuStore((state) => state.selectedLayers)
  const selected = selectedLayers.some((selected) => ids.includes(selected))
  // The page's selected blocks when this row is part of a multiple selection, for the marker
  // popup to edit them together.
  const selection =
    selectedLayers.length > 1 && selectedLayers.includes(layer.id)
      ? texts.filter(
          (text): text is { layer: BlockLayer; locked: boolean } =>
            isBlockLayer(text.layer) && selectedLayers.includes(text.layer.id),
        )
      : null
  const setStoryHover = useKoharuStore((state) => state.setStoryHover)
  // A press that selects the row handles its focus too, so a Ctrl/Cmd toggle off stays off.
  const pointed = useRef(false)

  // As Layers deletes a layer: Undo brings it back, so nothing asks first.
  const removal = useMutation({
    mutationFn: () => deleteLayers([layer.id]),
    onSuccess: () => {
      const { selectedLayers, selectLayers } = useKoharuStore.getState()
      selectLayers(selectedLayers.filter((selected) => !ids.includes(selected)))
    },
  })

  const name = plainText(isBlockLayer(layer) ? (layer.translation ?? layer.source) : layer)
  // That a block is a sound effect, and its kernel when it isn't antique, the common case, so a
  // wrong guess stands out.
  const kernel = isBlockLayer(layer) ? layer.translation?.style?.kernel : undefined
  const kind =
    [
      isBlockLayer(layer) && layer.role === 'sfx' ? t('story.sfx') : null,
      kernel && kernel !== 'antique' ? t(`styles.kernels.${kernel}`) : null,
    ]
      .filter(Boolean)
      .join(' · ') || null
  const field =
    'min-h-8 w-full max-w-full min-w-0 resize-none overflow-hidden rounded-md bg-background px-1.5 py-1 text-[12px] leading-4 focus-visible:border-sky-400 focus-visible:ring-sky-400/50 md:text-[12px]'
  return (
    <div
      data-selected={selected}
      data-pinned={pinned}
      className='group grid grid-cols-[auto_minmax(0,1fr)] gap-1 rounded-md p-1 data-[pinned=true]:bg-emerald-500/15 data-[pinned=true]:ring-1 data-[pinned=true]:ring-emerald-500/60 data-[pinned=true]:ring-inset data-[selected=true]:bg-sky-500/20 data-[selected=true]:ring-1 data-[selected=true]:ring-sky-400/60 data-[selected=true]:ring-inset data-[pinned=true]:data-[selected=true]:bg-emerald-500/30 data-[pinned=true]:data-[selected=true]:ring-emerald-500/60'
      onPointerDown={(event) => {
        // Controls in the row act on the text without selecting it, the
        // reading number copies or shows it, and a pop-up's own content is
        // portalled outside the row, though its events still bubble here.
        if (event.button !== 0) return
        if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target))
          return
        if (event.target.closest('button, [data-slot=reading-number]')) return
        pointed.current = true
        onSelect(event.ctrlKey || event.metaKey, event.shiftKey)
        window.addEventListener('pointerup', () => (pointed.current = false), { once: true })
      }}
      onFocus={(event) => {
        // Controls in the row act on the text without selecting it, and a
        // pop-up's trigger keeps the focus while its menu is open.
        if (
          !(event.target instanceof HTMLElement) ||
          !event.currentTarget.contains(event.target) ||
          event.target.closest('button')
        )
          return
        if (pointed.current) {
          pointed.current = false
          return
        }
        onSelect(false, false)
      }}
      // The canvas outlines only the texts of the page it shows.
      onPointerEnter={() => shown && setStoryHover(layer.id)}
      onPointerLeave={() => setStoryHover(null)}
    >
      <div className='flex flex-col items-center gap-1'>
        {isBlockLayer(layer) ? (
          <button
            type='button'
            aria-label={t('story.copySource')}
            title={t('story.copySource')}
            disabled={!plainText(layer.source).trim()}
            className='flex h-4 min-w-4 cursor-pointer items-center justify-center rounded-full enabled:hover:ring-2 enabled:hover:ring-ring/50 disabled:cursor-default'
            onClick={() => copy.mutate(sourceLines([plainText(layer.source)]))}
          >
            {copy.isSuccess ? <Check className='size-4' /> : badge}
          </button>
        ) : (
          badge
        )}
        {handle}
        <Button
          type='button'
          variant='outline'
          size='icon-xs'
          aria-label={pinned ? t('story.unpin') : t('story.pin')}
          title={pinned ? t('story.unpin') : t('story.pin')}
          className='size-5 rounded-md text-muted-foreground opacity-0 group-hover:opacity-100 group-data-[pinned=true]:text-emerald-600 group-data-[pinned=true]:opacity-100 group-data-[selected=true]:opacity-100 focus-visible:opacity-100'
          onClick={onPin}
        >
          {pinned ? <PinOff className='size-3' /> : <Pin className='size-3' />}
        </Button>
        {isBlockLayer(layer) && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type='button'
                  variant='outline'
                  size='icon-xs'
                  aria-label={t('story.translate', { name: plainText(layer.source) })}
                  disabled={locked || marked(layer, 'ignore_translation')}
                  className={cn(
                    'size-5 rounded-md opacity-0 group-hover:opacity-100 group-data-[selected=true]:opacity-100 focus-visible:opacity-100',
                    pinned
                      ? 'border-emerald-600/30 bg-emerald-600/15 text-emerald-600 hover:bg-emerald-600/25 hover:text-emerald-600 dark:border-emerald-500/40 dark:bg-emerald-500/20 dark:text-emerald-400 dark:hover:bg-emerald-500/30 dark:hover:text-emerald-400'
                      : 'border-primary/20 bg-primary/15 text-accent-foreground hover:bg-primary/25 hover:text-accent-foreground dark:border-primary/30 dark:bg-primary/25 dark:hover:bg-primary/35 group-data-[selected=true]:border-sky-500/25 group-data-[selected=true]:bg-sky-500/15 group-data-[selected=true]:text-sky-700 group-data-[selected=true]:hover:bg-sky-500/25 group-data-[selected=true]:hover:text-sky-700 dark:group-data-[selected=true]:border-sky-400/30 dark:group-data-[selected=true]:bg-sky-400/20 dark:group-data-[selected=true]:text-sky-300 dark:group-data-[selected=true]:hover:bg-sky-400/35 dark:group-data-[selected=true]:hover:text-sky-300',
                  )}
                  onClick={() => send(commands.runPipeline, { blocks: [layer.id] }, ['translate'])}
                />
              }
            >
              <Languages className='size-3' />
            </TooltipTrigger>
            <TooltipContent side='left'>
              {t('story.translate', { name: plainText(layer.source) })}
            </TooltipContent>
          </Tooltip>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type='button'
                variant='outline'
                size='icon-xs'
                aria-label={t('navigator.actionsFor', { page: name })}
                className='size-5 rounded-md text-muted-foreground opacity-0 group-hover:opacity-100 group-data-[selected=true]:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100'
              />
            }
          >
            <MoreHorizontal className='size-3' />
          </DropdownMenuTrigger>
          <DropdownMenuContent align='start' className='w-auto min-w-20'>
            {isBlockLayer(layer) &&
              (['recognize', 'inpaint'] as const).map((stage) => (
                <DropdownMenuItem
                  key={stage}
                  disabled={locked || (stage === 'inpaint' && marked(layer, 'ignore_inpaint'))}
                  onClick={() => send(commands.runPipeline, { blocks: [layer.id] }, [stage])}
                >
                  {t(`phase.${stage}`)}
                </DropdownMenuItem>
              ))}
            <DropdownMenuItem
              variant='destructive'
              disabled={locked}
              onClick={() => removal.mutate()}
            >
              {t('navigator.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className='grid min-w-0 gap-1'>
        {isBlockLayer(layer) ? (
          <>
            <ContextRow
              layer={layer.id}
              context={contextOf(layer)}
              locked={locked}
              ignored={{
                ignore_translation: marked(layer, 'ignore_translation'),
                hide_translation: marked(layer, 'hide_translation'),
                ignore_inpaint: marked(layer, 'ignore_inpaint'),
              }}
              typeId={typeOf(layer)}
              speakerIds={speakerIdsOf(layer)}
              types={types}
              speakers={speakers}
              selection={selection}
            />
            {kind && (
              <span className='px-0.5 text-[8px] font-medium tracking-[0.06em] text-muted-foreground uppercase'>
                {kind}
              </span>
            )}
            <CommitTextarea
              aria-label={t('layers.sourceLabel', { name })}
              placeholder={t('inspector.source')}
              wrap='soft'
              disabled={locked}
              className={`${field} text-muted-foreground`}
              value={plainText(layer.source)}
              onCommit={(text) => send(setSourceText, layer.id, text)}
            />
            <CommitTextarea
              aria-label={t('layers.translationLabel', { name })}
              placeholder={t('inspector.translation')}
              wrap='soft'
              disabled={locked}
              className={`${field} border-primary/25 group-data-[selected=true]:border-sky-400/60`}
              value={plainText(layer.translation)}
              onCommit={(text) => send(setText, layer.id, text)}
            />
          </>
        ) : (
          <CommitTextarea
            aria-label={t('layers.textLabel', { name })}
            placeholder={t('inspector.text')}
            wrap='soft'
            disabled={locked}
            className={field}
            value={plainText(layer)}
            onCommit={(text) => send(setText, layer.id, text)}
          />
        )}
      </div>
    </div>
  )
}
