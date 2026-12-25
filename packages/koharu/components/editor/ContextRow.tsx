'use client'

import { Plus } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { setContext } from '@/lib/context'
import { setMark, type Mark } from '@/lib/marks'
import { send } from '@/lib/queries'
import type { LayerId } from '@koharu/ipc/protocol'
import { Checkbox } from '@koharu/ui/components/checkbox'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@koharu/ui/components/popover'
import { Textarea } from '@koharu/ui/components/textarea'

/** The row above a text's source: what it ignores and its action context, which open to be edited,
 * or a button that shows on hover when there's neither. Closing the pop-up saves the context and
 * Escape doesn't; a checkbox saves as it's ticked. */
export function ContextRow({
  layer,
  context,
  locked,
  ignored,
}: {
  layer: LayerId
  context: string
  locked: boolean
  ignored: Record<Mark, boolean>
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
    { mark: 'ignore_translation', box: 'story.ignoreTranslation', chip: 'story.noTranslation' },
    { mark: 'ignore_inpaint', box: 'story.ignoreInpaint', chip: 'story.noInpaint' },
  ] as const
  const chips = marks
    .filter(({ mark }) => ignored[mark])
    .map(({ mark, chip }) => (
      <span
        key={mark}
        className='shrink-0 rounded-sm bg-muted px-1 text-[9px] leading-4 font-medium text-muted-foreground'
      >
        {t(chip)}
      </span>
    ))
  const summary = (
    <>
      {chips}
      {context && <span className='min-w-0 truncate italic'>{context}</span>}
    </>
  )
  const filled = context || chips.length > 0

  // Every row keeps its height, so nothing shifts as the button shows.
  if (locked) {
    return (
      <p
        className='flex h-5 min-w-0 items-center gap-1 px-0.5 text-[11px] leading-5 text-muted-foreground'
        title={context}
      >
        {summary}
      </p>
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
                ? 'flex h-5 w-full min-w-0 cursor-pointer items-center gap-1 rounded-sm px-0.5 text-left text-[11px] leading-5 text-muted-foreground hover:bg-muted'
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
        className='w-64 max-w-(--available-width)'
      >
        {marks.map(({ mark, box }) => (
          <label key={mark} className='flex cursor-pointer items-center gap-1.5 text-xs'>
            <Checkbox
              checked={ignored[mark]}
              onCheckedChange={(on) => send(setMark, layer, mark, on === true)}
            />
            {t(box)}
          </label>
        ))}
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
      </PopoverContent>
    </Popover>
  )
}
