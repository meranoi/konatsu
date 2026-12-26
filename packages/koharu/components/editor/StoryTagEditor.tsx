'use client'

import { useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'

import { ColorWell } from '@/components/controls/ColorWell'
import { toHex, toRgba } from '@/lib/color'
import type { StoryTag } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@koharu/ui/components/dialog'
import { Input } from '@koharu/ui/components/input'
import { Textarea } from '@koharu/ui/components/textarea'

export type StoryTagKind = 'type' | 'speaker'

/** The dialog that adds or edits a project type or speaker, to the left of the Story pop-up. */
export function StoryTagEditor({
  kind,
  tag,
  anchor,
  onOpenChange,
  onSave,
  onDelete,
}: {
  kind: StoryTagKind
  /** The tag being edited; absent when adding one. */
  tag?: StoryTag
  /** The Story pop-up's box, which the dialog sits left of. */
  anchor: DOMRect | null
  onOpenChange: (open: boolean) => void
  onSave: (tag: StoryTag) => void
  onDelete?: () => void
}) {
  const { t } = useTranslation()
  const [name, setName] = useState(tag?.name ?? '')
  const [instruction, setInstruction] = useState(tag?.instruction ?? '')
  const [background, setBackground] = useState(tag ? toHex(tag.background) : '#FFFFFF')
  const [color, setColor] = useState(tag ? toHex(tag.color) : '#000000')
  const title = t(
    kind === 'type'
      ? tag
        ? 'story.editType'
        : 'story.addType'
      : tag
        ? 'story.editSpeaker'
        : 'story.addSpeaker',
  )
  const submit = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    onSave({
      id: tag?.id ?? crypto.randomUUID(),
      name: trimmed,
      background: toRgba(background),
      color: toRgba(color),
      instruction: instruction.trim(),
    })
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className='w-72 max-w-[calc(100%-2rem)] translate-x-0 translate-y-0' style={position(anchor)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className='grid gap-2.5'>
          <label className='grid gap-1'>
            <span className='text-[10.5px] font-medium'>{t('story.tagName')}</span>
            <Input
              autoFocus
              autoComplete='off'
              value={name}
              placeholder={t(
                kind === 'type' ? 'story.typeNamePlaceholder' : 'story.speakerNamePlaceholder',
              )}
              onChange={(event) => setName(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) submit()
              }}
            />
          </label>
          <label className='grid gap-1'>
            <span className='text-[10.5px] font-medium'>{t('story.tagInstruction')}</span>
            <Textarea
              rows={3}
              value={instruction}
              placeholder={t('story.tagInstructionPlaceholder')}
              onChange={(event) => setInstruction(event.currentTarget.value)}
            />
          </label>
          <div className='grid grid-cols-2 gap-3'>
            <div className='grid gap-1'>
              <span className='text-[10.5px] font-medium'>{t('story.tagBackground')}</span>
              <ColorWell
                label={t('story.tagBackground')}
                size='sm'
                value={background}
                onChange={setBackground}
              />
            </div>
            <div className='grid gap-1'>
              <span className='text-[10.5px] font-medium'>{t('story.tagTextColor')}</span>
              <ColorWell
                label={t('story.tagTextColor')}
                size='sm'
                value={color}
                onChange={setColor}
              />
            </div>
          </div>
        </div>
        <DialogFooter>
          {onDelete ? (
            <Button type='button' variant='destructive' onClick={onDelete}>
              {t('navigator.delete')}
            </Button>
          ) : null}
          <Button type='button' variant='outline' onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button type='button' disabled={!name.trim()} onClick={submit}>
            {t('story.saveTag')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The box of the dialog left of the Story pop-up, falling to its right, or the viewport's
 * edge when there is no room. */
function position(anchor: DOMRect | null): CSSProperties | undefined {
  if (!anchor || typeof window === 'undefined') return undefined
  const width = 288
  const gap = 18
  let left = anchor.left - width - gap
  if (left < gap) left = anchor.right + gap + width <= window.innerWidth - gap ? anchor.right + gap : gap
  const top = Math.max(gap, Math.min(anchor.top, window.innerHeight - 360))
  return { left, top, transform: 'none', maxHeight: 'calc(100vh - 16px)' }
}
