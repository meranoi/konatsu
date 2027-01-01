import { cn } from '@koharu/ui/lib/utils'

/** A text's place in reading order, as a badge: filled for dialogue, outlined for a sound
 * effect, as the canvas draws it while Story shows. A pinned text's badge is green and shows its
 * place in the pinned queue until the pointer is on it. */
export function ReadingNumber({
  number,
  sfx,
  pin,
}: {
  number: number
  sfx: boolean
  pin?: number
}) {
  const badge = (
    <span
      data-slot='reading-number'
      className={cn(
        'inline-grid h-4 min-w-4 place-items-center rounded-full border border-sky-500 px-1 text-[9px] leading-none font-semibold tabular-nums',
        sfx ? 'bg-background text-sky-600 dark:text-sky-400' : 'bg-sky-500 text-white',
      )}
    >
      {number}
    </span>
  )
  if (pin === undefined) return badge
  return (
    <span data-slot='reading-number' className='group/number inline-grid'>
      <span
        data-slot='pin-number'
        className={cn(
          'inline-grid h-4 min-w-4 place-items-center rounded-full border border-emerald-600 px-1 text-[9px] leading-none font-semibold tabular-nums group-hover/number:hidden',
          sfx ? 'bg-background text-emerald-600' : 'bg-emerald-600 text-white',
        )}
      >
        {pin}
      </span>
      <span className='hidden group-hover/number:inline-grid'>{badge}</span>
    </span>
  )
}
