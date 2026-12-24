'use client'

import { Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { setContext } from '@/lib/context'
import { send } from '@/lib/queries'
import type { LayerId } from '@koharu/ipc/protocol'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@koharu/ui/components/popover'
import { Textarea } from '@koharu/ui/components/textarea'

/** The row above a text's source: its action context, which opens to be edited, or a button that
 * shows on hover to add one. Closing the pop-up saves and Escape doesn't. */
export function ContextRow({
  layer,
  context,
  locked,
}: {
  layer: LayerId
  context: string
  locked: boolean
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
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

  // Every row keeps its height, so nothing shifts as the button shows.
  if (locked) {
    return (
      <p className='min-h-5 px-0.5 text-[11px] leading-4 break-words whitespace-pre-wrap text-muted-foreground italic'>
        {context}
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
        render={
          <button
            type='button'
            className={
              context
                ? 'min-h-5 w-full cursor-pointer rounded-sm px-0.5 text-left text-[11px] leading-4 break-words whitespace-pre-wrap text-muted-foreground italic hover:bg-muted'
                : 'flex h-5 w-fit cursor-pointer items-center gap-0.5 rounded-sm px-0.5 text-[10px] text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-muted focus-visible:opacity-100 data-popup-open:opacity-100'
            }
          />
        }
      >
        {context || (
          <>
            <Plus className='size-3' />
            {t('story.addContext')}
          </>
        )}
      </PopoverTrigger>
      <PopoverContent align='start' side='top'>
        <PopoverTitle>{t('story.context')}</PopoverTitle>
        <Textarea
          aria-label={t('story.context')}
          rows={3}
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
