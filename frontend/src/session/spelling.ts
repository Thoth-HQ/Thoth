import type { SpellingPracticeItem } from '../types/api'
import { getCachedActiveDeckId } from './cache'
import { getCachedDistractorPool, getCachedProgress } from './packStore'

export type SpellingOutcome = 'exact' | 'accent' | 'wrong'

export interface SpellingDiff {
  typed: Array<{ char: string; status: 'match' | 'wrong' }>
  expected: Array<{ char: string; status: 'match' | 'missing' }>
}

export interface SpellingCheckResult {
  outcome: SpellingOutcome
  correct: boolean
  matchedTarget: string
  diff: SpellingDiff
}

export function normalizeSpelling(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').replace(/[’‘ʼ]/g, "'").normalize('NFC').toLocaleLowerCase('nl')
}

export function stripDiacritics(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
}

export function diffSpelling(typed: string, target: string): SpellingDiff {
  const diff: SpellingDiff = {
    typed: Array.from(typed, char => ({ char, status: 'wrong' })),
    expected: Array.from(target, char => ({ char, status: 'missing' })),
  }
  const a = diff.typed.map(({ char }) => char.toLocaleLowerCase('nl'))
  const b = diff.expected.map(({ char }) => char.toLocaleLowerCase('nl'))
  const cost = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => i + j))
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const diagonal = cost[i - 1][j - 1]
      cost[i][j] = a[i - 1] === b[j - 1] ? diagonal : 1 + Math.min(diagonal, cost[i - 1][j], cost[i][j - 1])
    }
  }

  // Unpaired characters retain their initial wrong/missing status.
  let i = a.length
  let j = b.length
  while (i && j) {
    if (a[i - 1] === b[j - 1]) {
      diff.typed[--i].status = 'match'
      diff.expected[--j].status = 'match'
    } else if (cost[i][j] === cost[i - 1][j - 1] + 1) {
      i--
      j--
    } else if (cost[i][j] === cost[i - 1][j] + 1) {
      i--
    } else {
      j--
    }
  }
  return diff
}

export function checkSpelling(
  input: string, item: Pick<SpellingPracticeItem, 'lemma' | 'variants' | 'article'>,
): SpellingCheckResult {
  const targets = [...new Set([item.lemma, ...(item.variants ?? [])].filter(Boolean))]
    .map(original => ({ original, normalized: normalizeSpelling(original) }))
  const normalized = normalizeSpelling(input)
  const inputs = [normalized]
  const { article } = item
  if ((article === 'de' || article === 'de/het') && normalized.startsWith('de ')) {
    inputs.push(normalized.slice(3))
  } else if ((article === 'het' || article === 'de/het') && normalized.startsWith('het ')) {
    inputs.push(normalized.slice(4))
  }

  for (const outcome of ['exact', 'accent'] as const) {
    const fold = outcome === 'exact' ? (value: string) => value : stripDiacritics
    for (const candidate of inputs) {
      const key = fold(candidate)
      const match = targets.find(target => fold(target.normalized) === key)
      if (match) {
        return { outcome, correct: true, matchedTarget: match.original, diff: diffSpelling(candidate, match.original) }
      }
    }
  }
  return { outcome: 'wrong', correct: false, matchedTarget: item.lemma, diff: diffSpelling(inputs.at(-1)!, item.lemma) }
}

const letter = /^\p{L}$/u

export function maxSpellingHints(lemma: string): number {
  return Math.max(0, Array.from(lemma).filter(char => letter.test(char)).length - 1)
}

export function buildSpellingHint(lemma: string, revealCount: number): string {
  let remaining = Math.max(0, Math.min(Math.floor(revealCount), maxSpellingHints(lemma)))
  return Array.from(lemma, char => !letter.test(char) || remaining-- > 0 ? char : '_').join(' ')
}

export function sampleLocalSpelling(userId: number, limit = 15): SpellingPracticeItem[] | null {
  const deckId = getCachedActiveDeckId(userId) ?? 0
  const tiers: SpellingPracticeItem[][] = [[], [], [], []]
  for (const { word, sameDeck } of getCachedDistractorPool(userId, deckId)) {
    if (!word.audio_word_url?.trim()) continue
    const progress = getCachedProgress(userId, word.id)
    const weak = progress?.status === 'learned' && progress.consecutive_lapses >= 2
    const tier = tiers[weak ? 0 : progress ? 1 : sameDeck ? 2 : 3]
    tier.push({
      word_id: word.id, lemma: word.lemma, variants: word.variants ?? [],
      syllables: word.syllables ?? null, article: word.article ?? null, pos: word.pos ?? '',
      en: word.senses[0]?.en ?? '', audio_word_url: word.audio_word_url,
    })
  }

  const items: SpellingPracticeItem[] = []
  for (const tier of tiers) {
    // Sample without replacement, shuffling only the portion needed for this session.
    while (tier.length && items.length < limit) {
      const index = Math.floor(Math.random() * tier.length)
      items.push(tier[index])
      tier[index] = tier[tier.length - 1]
      tier.pop()
    }
  }
  return items.length < Math.min(limit, 5) ? null : items
}
