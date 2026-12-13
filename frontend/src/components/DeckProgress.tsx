import type { DeckSummary } from '../types/api'

export function DeckProgress({ deck, current }: { deck: DeckSummary; current?: boolean }) {
  const done = deck.learned_words + deck.mastered_words
  const ratio = deck.total_words ? done / deck.total_words : 0
  return (
    <>
      <span className="flex items-center gap-2">
        <span className="min-w-0 wrap-anywhere">{deck.name}</span>
        {current && <span className="shrink-0 text-sm font-medium text-[var(--accent-teal-ink)]">当前</span>}
        <span className="ml-auto shrink-0 text-sm text-[var(--ink-muted)] tabular-nums">{done} / {deck.total_words}</span>
      </span>
      <span aria-hidden="true" className="mt-2 block h-1.5 overflow-hidden rounded-pill bg-black/10">
        <span className="block h-full origin-left bg-[var(--accent-teal)]" style={{ transform: `scaleX(${ratio})` }} />
      </span>
    </>
  )
}
