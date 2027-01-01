'use client'

import { Eraser, EyeOff, Languages, Plus } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { StoryTagEditor, type StoryTagKind } from '@/components/editor/StoryTagEditor'
import { setContext } from '@/lib/context'
import type { BlockLayer } from '@/lib/document'
import { marked, setMark, setMarks, type Mark } from '@/lib/marks'
import { send } from '@/lib/queries'
import {
  saveSpeakers,
  saveTypes,
  setSpeakerLists,
  setSpeakers,
  setType,
  setTypes,
  speakerIdsOf,
  typeOf,
} from '@/lib/tags'
import type { LayerId, Rgba, StoryTag, StoryTagId } from '@koharu/ipc/protocol'
import { Checkbox } from '@koharu/ui/components/checkbox'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@koharu/ui/components/popover'
import { Textarea } from '@koharu/ui/components/textarea'
import { cn } from '@koharu/ui/lib/utils'

function cssColor([r, g, b, a]: Rgba): string {
  return (
    'rgba(' +
    Math.round(r * 255) +
    ', ' +
    Math.round(g * 255) +
    ', ' +
    Math.round(b * 255) +
    ', ' +
    a +
    ')'
  )
}

function tagTitle(tag: StoryTag): string {
  return tag.instruction ? tag.name + ': ' + tag.instruction : tag.name
}

function Tag({
  tag,
  selected,
  onToggle,
  onContextMenu,
}: {
  tag: StoryTag
  selected?: boolean
  onToggle?: () => void
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void
}) {
  const style = {
    backgroundColor: cssColor(tag.background),
    color: cssColor(tag.color),
  }
  if (!onToggle) {
    return (
      <span
        title={tagTitle(tag)}
        style={style}
        className='max-w-24 shrink-0 truncate rounded-sm px-1 text-[10px] leading-4 font-medium ring-1 ring-inset ring-foreground/15'
      >
        {tag.name}
      </span>
    )
  }
  return (
    <button
      type='button'
      aria-pressed={selected === true}
      title={tagTitle(tag)}
      style={style}
      className={cn(
        'inline-flex max-w-full min-w-0 cursor-pointer items-center rounded-sm px-1.5 py-0.5 text-left text-[10px] leading-4 font-medium ring-1 ring-inset ring-foreground/15 transition-opacity focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        selected ? 'opacity-100' : 'opacity-50 hover:opacity-75',
      )}
      onClick={onToggle}
      onContextMenu={onContextMenu}
    >
      <span className='min-w-0 break-words'>{tag.name}</span>
    </button>
  )
}

function AddTag({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type='button'
      aria-label={label}
      title={label}
      className='inline-flex size-5 cursor-pointer items-center justify-center rounded-sm border border-dashed border-border text-muted-foreground hover:bg-muted hover:text-foreground'
      onClick={onClick}
    >
      <Plus className='size-3' />
    </button>
  )
}

/** The menu a right-click on a tag opens, at the pointer. */
function TagMenu({
  x,
  y,
  onEdit,
  onDelete,
  onClose,
}: {
  x: number
  y: number
  onEdit: () => void
  onDelete: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [onClose])
  const left = Math.max(4, Math.min(x, window.innerWidth - 96))
  const top = Math.max(4, Math.min(y, window.innerHeight - 72))
  const item =
    'flex min-h-7 w-full cursor-default items-center rounded-md px-2 py-0.5 text-left text-[11px] outline-hidden select-none hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground'
  return createPortal(
    <>
      <div
        className='fixed inset-0 z-50'
        onPointerDown={onClose}
        onContextMenu={(event) => {
          event.preventDefault()
          onClose()
        }}
      />
      <div
        role='menu'
        className='fixed z-50 min-w-20 rounded-xl border border-border/50 bg-popover p-1 text-popover-foreground shadow-sm'
        style={{ left, top }}
      >
        <button type='button' role='menuitem' className={item} onClick={onEdit}>
          {t('story.editTag')}
        </button>
        <button
          type='button'
          role='menuitem'
          className={cn(
            item,
            'text-destructive hover:bg-destructive/10 hover:text-destructive focus:bg-destructive/10 focus:text-destructive',
          )}
          onClick={onDelete}
        >
          {t('navigator.delete')}
        </button>
      </div>
    </>,
    document.body,
  )
}

/** The row above a text's source: its type, speakers, what it ignores, and its action context, which
 * open to be edited, or a button that shows on hover when there's none. Closing the pop-up saves the
 * context and Escape doesn't; a checkbox or tag saves as it's clicked. */
export function ContextRow({
  layer,
  context,
  locked,
  ignored,
  typeId,
  speakerIds,
  types,
  speakers,
  selection,
}: {
  layer: LayerId
  context: string
  locked: boolean
  ignored: Record<Mark, boolean>
  typeId: StoryTagId | null
  speakerIds: StoryTagId[]
  types: StoryTag[]
  speakers: StoryTag[]
  /** The page's selected blocks when this row is part of a multiple selection: type, speakers,
   * and marks apply to every unlocked one, and a value they don't share shows mixed. */
  selection?: { layer: BlockLayer; locked: boolean }[] | null
}) {
  const { t } = useTranslation()
  // The blocks a marker edit applies to: the whole selection's unlocked ones when this row is
  // part of a multiple selection, else none, which edits this row alone.
  const targets = selection
    ? selection.filter((target) => !target.locked).map((target) => target.layer)
    : null
  const shared = targets && targets.length > 0 ? targets : null
  const markState = (mark: Mark) => {
    if (!shared) return { on: ignored[mark], mixed: false }
    const all = shared.every((layer) => marked(layer, mark))
    const some = shared.some((layer) => marked(layer, mark))
    return { on: all, mixed: some && !all }
  }
  /** Whether every target shares `id` as its type, or this row has it when editing it alone. */
  const hasType = (id: StoryTagId) =>
    shared ? shared.every((layer) => typeOf(layer) === id) : typeId === id
  /** Whether every target names `id` as a speaker, or this row does when editing it alone. */
  const hasSpeaker = (id: StoryTagId) =>
    shared ? shared.every((layer) => speakerIdsOf(layer).includes(id)) : speakerIds.includes(id)
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<{
    kind: StoryTagKind
    tag?: StoryTag
    anchor: DOMRect | null
  } | null>(null)
  const [menu, setMenu] = useState<{
    kind: StoryTagKind
    tag: StoryTag
    x: number
    y: number
  } | null>(null)
  // The list the row scrolls in, which the pop-up stays inside.
  const [list, setList] = useState<Element | null>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const anchorRef = useRef<DOMRect | null>(null)
  const findList = useCallback((node: HTMLElement | null) => {
    if (node) setList(node.closest('[data-slot=scroll-area-viewport]'))
  }, [])
  // What's typed and not yet saved, or null.
  const draft = useRef<string | null>(null)

  const save = () => {
    const text = draft.current?.trim()
    draft.current = null
    if (text !== undefined && text !== context) send(setContext, layer, text || null)
  }
  // The row can go while the pop-up is open, as when its page scrolls far away.
  const latest = useRef(save)
  latest.current = save
  useEffect(() => () => latest.current(), [])

  const anchor = () => popupRef.current?.getBoundingClientRect() ?? anchorRef.current
  const openEditor = (kind: StoryTagKind, tag?: StoryTag) => {
    const box = anchor()
    if (box) anchorRef.current = box
    setEditing({ kind, tag, anchor: box })
  }
  const openMenu = (event: MouseEvent<HTMLButtonElement>, kind: StoryTagKind, tag: StoryTag) => {
    event.preventDefault()
    const box = anchor()
    if (box) anchorRef.current = box
    setMenu({ kind, tag, x: event.clientX, y: event.clientY })
  }
  const removeTag = (kind: StoryTagKind, id: StoryTagId) => {
    if (kind === 'type') send(saveTypes, types.filter((tag) => tag.id !== id))
    else send(saveSpeakers, speakers.filter((tag) => tag.id !== id))
  }
  const saveTag = (tag: StoryTag) => {
    if (!editing) return
    const tags = editing.kind === 'type' ? types : speakers
    const exists = tags.some((entry) => entry.id === tag.id)
    const next = exists
      ? tags.map((entry) => (entry.id === tag.id ? tag : entry))
      : [...tags, tag]
    if (editing.kind === 'type') send(saveTypes, next)
    else send(saveSpeakers, next)
    setEditing(null)
  }
  const deleteEdited = () => {
    if (!editing?.tag) return
    removeTag(editing.kind, editing.tag.id)
    setEditing(null)
  }

  const marks = [
    { mark: 'ignore_inpaint', box: 'story.ignoreInpaint', chip: 'story.noInpaint', Icon: Eraser },
    {
      mark: 'ignore_translation',
      box: 'story.ignoreTranslation',
      chip: 'story.noTranslation',
      Icon: Languages,
    },
    {
      mark: 'hide_translation',
      box: 'story.hideTranslation',
      chip: 'story.translationHidden',
      Icon: EyeOff,
    },
  ] as const
  const chips = marks
    .filter(({ mark }) => ignored[mark])
    // The icon struck through, its words kept for the tooltip and screen readers. The eye's own
    // drawing has the stroke already.
    .map(({ mark, chip, Icon }) => (
      <span
        key={mark}
        role='img'
        aria-label={t(chip)}
        title={t(chip)}
        className={cn(
          'relative flex size-4 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground',
          Icon !== EyeOff &&
            'after:absolute after:h-px after:w-3.5 after:-rotate-45 after:bg-current',
        )}
      >
        <Icon className='size-3' />
      </span>
    ))
  const typeTag = types.find((tag) => tag.id === typeId)
  const selectedSpeakers = speakers.filter((tag) => speakerIds.includes(tag.id))
  const hasTop = Boolean(typeTag) || selectedSpeakers.length > 0 || chips.length > 0
  const summary = (
    <>
      {hasTop && (
        <span
          className={cn(
            'flex min-w-0 items-center gap-1 overflow-hidden',
            locked && 'opacity-50 grayscale',
          )}
        >
          {typeTag && <Tag tag={typeTag} />}
          {selectedSpeakers.map((tag) => (
            <Tag key={tag.id} tag={tag} />
          ))}
          {chips}
        </span>
      )}
      {context && <span className='min-w-0 truncate italic'>{context}</span>}
    </>
  )
  const filled = hasTop || Boolean(context)

  // Every row keeps its height, so nothing shifts as the button shows.
  if (locked) {
    return (
      <div
        className='flex min-h-5 min-w-0 flex-col gap-0.5 p-0.5 text-[11px] leading-5 text-muted-foreground'
        title={context || undefined}
      >
        {summary}
      </div>
    )
  }
  const renderMenu = () => {
    if (!menu) return null
    const { kind, tag, x, y } = menu
    return (
      <TagMenu
        x={x}
        y={y}
        onEdit={() => {
          setMenu(null)
          openEditor(kind, tag)
        }}
        onDelete={() => {
          setMenu(null)
          removeTag(kind, tag.id)
        }}
        onClose={() => setMenu(null)}
      />
    )
  }

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next, details) => {
          if (!next && (editing || menu)) return
          if (!next) {
            if (details.reason === 'escape-key') draft.current = null
            else save()
          }
          setOpen(next)
        }}
      >
        <PopoverTrigger
          ref={findList}
          render={
            <button
              type='button'
              className={
                filled
                  ? 'flex min-h-5 w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-sm p-0.5 text-left text-[11px] leading-5 text-muted-foreground transition-colors hover:bg-muted/60 data-popup-open:bg-muted/60'
                  : 'flex h-5 w-fit cursor-pointer items-center gap-0.5 rounded-sm p-0.5 text-[10px] text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-muted/60 focus-visible:opacity-100 data-popup-open:opacity-100'
              }
            />
          }
        >
          {filled ? (
            summary
          ) : (
            <>
              <Plus className='size-3' />
              {t('story.addMark')}
            </>
          )}
        </PopoverTrigger>
        {/* Hidden while its line is scrolled out of the list, and back when it returns. */}
        <PopoverContent
          align='start'
          side='top'
          collisionBoundary={list ?? undefined}
          positionerClassName='data-anchor-hidden:invisible'
          className='w-72 max-w-(--available-width)'
        >
          <div ref={popupRef} className='grid gap-2.5'>
            <div className='grid gap-1'>
              <p className='text-[10.5px] font-medium'>{t('story.type')}</p>
              <div className='flex flex-wrap gap-1'>
                {types.map((tag) => {
                  const on = hasType(tag.id)
                  return (
                    <Tag
                      key={tag.id}
                      tag={tag}
                      selected={on}
                      onToggle={() =>
                        shared
                          ? send(
                              setTypes,
                              shared.map((layer) => layer.id),
                              on ? null : tag.id,
                            )
                          : send(setType, layer, on ? null : tag.id)
                      }
                      onContextMenu={(event) => openMenu(event, 'type', tag)}
                    />
                  )
                })}
                <AddTag label={t('story.addType')} onClick={() => openEditor('type')} />
              </div>
            </div>
            <div className='grid gap-1'>
              <p className='text-[10.5px] font-medium'>{t('story.speaker')}</p>
              <div className='flex flex-wrap gap-1'>
                {speakers.map((tag) => {
                  const on = hasSpeaker(tag.id)
                  return (
                    <Tag
                      key={tag.id}
                      tag={tag}
                      selected={on}
                      onToggle={() =>
                        shared
                          ? send(
                              setSpeakerLists,
                              shared.map((layer) => {
                                const ids = speakerIdsOf(layer)
                                return {
                                  layer: layer.id,
                                  speakers: on
                                    ? ids.filter((id) => id !== tag.id)
                                    : ids.includes(tag.id)
                                      ? ids
                                      : [...ids, tag.id],
                                }
                              }),
                            )
                          : send(
                              setSpeakers,
                              layer,
                              on
                                ? speakerIds.filter((id) => id !== tag.id)
                                : [...speakerIds, tag.id],
                            )
                      }
                      onContextMenu={(event) => openMenu(event, 'speaker', tag)}
                    />
                  )
                })}
                <AddTag label={t('story.addSpeaker')} onClick={() => openEditor('speaker')} />
              </div>
            </div>
            {marks.map(({ mark, box }) => {
              const state = markState(mark)
              return (
                <label key={mark} className='flex cursor-pointer items-center gap-1.5 text-xs'>
                  <Checkbox
                    checked={state.mixed ? 'indeterminate' : state.on}
                    onCheckedChange={(on) =>
                      shared
                        ? send(setMarks, shared.map((target) => target.id), mark, on === true)
                        : send(setMark, layer, mark, on === true)
                    }
                  />
                  {t(box)}
                </label>
              )
            })}
            <div className='grid gap-1'>
              <PopoverTitle className='text-[10.5px]'>{t('story.context')}</PopoverTitle>
              <Textarea
                aria-label={t('story.context')}
                rows={3}
                placeholder={t('story.contextPlaceholder')}
                defaultValue={context}
                onChange={(event) => {
                  draft.current = event.target.value
                }}
                // Escape that only ends an input method's composition leaves the pop-up open.
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && event.nativeEvent.isComposing)
                    event.stopPropagation()
                }}
              />
            </div>
          </div>
        </PopoverContent>
      </Popover>
      {renderMenu()}
      {editing && (
        <StoryTagEditor
          key={editing.tag ? editing.tag.id : editing.kind + '-new'}
          kind={editing.kind}
          tag={editing.tag}
          anchor={editing.anchor}
          onOpenChange={(next) => {
            if (!next) setEditing(null)
          }}
          onSave={saveTag}
          onDelete={editing.tag ? deleteEdited : undefined}
        />
      )}
    </>
  )
}
