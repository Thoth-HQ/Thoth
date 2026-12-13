export type Mastery = 0 | 1 | 2 | 3

export function MasteryDots({ lit }: { lit: Mastery }) {
  return (
    <span role="img" aria-label={`掌握进度 ${lit} / 3`} className="flex shrink-0 flex-col gap-1">
      {[3, 2, 1].map(level => (
        <span key={level} className={'size-2 rounded-pill ' +
          (level <= lit ? 'bg-[var(--accent-teal-ink)]' : 'bg-black/20')} />
      ))}
    </span>
  )
}
