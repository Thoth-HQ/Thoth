import { useT } from '../i18n/messages'
import type { DeckSummary } from '../types/api'

export function DeckProgress({ deck, current }: { deck: DeckSummary; current?: boolean }) {
  const t = useT()
  const done = deck.learned_words + deck.mastered_words
  const ratio = deck.total_words ? done / deck.total_words : 0
  return (
    <>
      <span className="flex items-center gap-2">
        <span className="min-w-0 font-medium wrap-anywhere">{deck.name}</span>
        {current ? (
          <span className="shrink-0 rounded-pill bg-[var(--surface-teal-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--accent-teal-ink)]">
            {t('Active')}
          </span>
        ) : deck.is_public === false && (
          <span className="shrink-0 rounded-pill bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--ink-muted)]">
            {t('Custom')}
          </span>
        )}
        <span className="ml-auto shrink-0 text-sm text-[var(--ink-muted)] tabular-nums">{done} / {deck.total_words}</span>
      </span>
      <span aria-hidden="true" className="mt-2 block h-1.5 overflow-hidden rounded-pill bg-black/10">
        <span className="block h-full origin-left bg-[var(--accent-teal)]" style={{ transform: `scaleX(${ratio})` }} />
      </span>
    </>
  )
}
