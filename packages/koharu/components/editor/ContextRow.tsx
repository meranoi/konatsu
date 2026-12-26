'use client'

import { Eraser, EyeOff, Languages, Plus } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { setContext } from '@/lib/context'
import { setMark, type Mark } from '@/lib/marks'
import { send } from '@/lib/queries'
import { setSpeakers, setType } from '@/lib/tags'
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
}: {
  tag: StoryTag
  selected?: boolean
  onToggle?: () => void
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
    >
      <span className='min-w-0 break-words'>{tag.name}</span>
    </button>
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
}: {
  layer: LayerId
  context: string
  locked: boolean
  ignored: Record<Mark, boolean>
  typeId: StoryTagId | null
  speakerIds: StoryTagId[]
  types: StoryTag[]
  speakers: StoryTag[]
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  // The list the row scrolls in, which the pop-up stays inside.
  const [list, setList] = useState<Element | null>(null)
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
        className='flex min-h-5 min-w-0 flex-col gap-0.5 px-0.5 text-[11px] leading-5 text-muted-foreground'
        title={context || undefined}
      >
        {summary}
      </div>
    )
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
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
                ? 'flex min-h-5 w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-sm px-0.5 text-left text-[11px] leading-5 text-muted-foreground hover:bg-muted'
                : 'flex h-5 w-fit cursor-pointer items-center gap-0.5 rounded-sm px-0.5 text-[10px] text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-muted focus-visible:opacity-100 data-popup-open:opacity-100'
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
        <div className='grid gap-1'>
          <p className='text-[10.5px] font-medium'>{t('story.type')}</p>
          <div className='flex flex-wrap gap-1'>
            {types.map((tag) => (
              <Tag
                key={tag.id}
                tag={tag}
                selected={typeTag?.id === tag.id}
                onToggle={() => send(setType, layer, typeTag?.id === tag.id ? null : tag.id)}
              />
            ))}
          </div>
        </div>
        <div className='grid gap-1'>
          <p className='text-[10.5px] font-medium'>{t('story.speaker')}</p>
          <div className='flex flex-wrap gap-1'>
            {speakers.map((tag) => {
              const selected = speakerIds.includes(tag.id)
              return (
                <Tag
                  key={tag.id}
                  tag={tag}
                  selected={selected}
                  onToggle={() =>
                    send(
                      setSpeakers,
                      layer,
                      selected
                        ? speakerIds.filter((id) => id !== tag.id)
                        : [...speakerIds, tag.id],
                    )
                  }
                />
              )
            })}
          </div>
        </div>
        {marks.map(({ mark, box }) => (
          <label key={mark} className='flex cursor-pointer items-center gap-1.5 text-xs'>
            <Checkbox
              checked={ignored[mark]}
              onCheckedChange={(on) => send(setMark, layer, mark, on === true)}
            />
            {t(box)}
          </label>
        ))}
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
              if (event.key === 'Escape' && event.nativeEvent.isComposing) event.stopPropagation()
            }}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}
