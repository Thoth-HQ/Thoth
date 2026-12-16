import type {
  Choice, HomeSummary, LearnSessionResult, LexicalWord, ProgressItem, ReviewQueueResult, ReviewSessionResult, Word,
} from '../types/api'
import {
  getCachedDeckPack, getCachedDistractorPool, getCachedProgress, getCachedWord, isUserProgressSynced,
} from './packStore'

type Candidate = Choice & { lemma: string; sameDeck: boolean }

function shuffle<T>(values: T[]) {
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const value = values[i]
    values[i] = values[j]
    values[j] = value
  }
  return values
}

export function selectChoicesLocal(target: Choice, synonyms: readonly string[], pool: readonly Candidate[]): Choice[] {
  const excluded = new Set<string>()
  for (const word of synonyms) {
    const lemma = word.trim().toLowerCase()
    excluded.add(lemma)
    excluded.add(lemma.replace(/^zich /, '').replace(/ \(zich\)$/, ''))
  }
  const tiers: Choice[][] = [[], [], [], []]
  for (const { word_id, pos, en, lemma, sameDeck } of shuffle([...pool])) {
    if (!en || word_id === target.word_id || excluded.has(lemma.toLowerCase())) continue
    const tier = tiers[(sameDeck ? 0 : 2) + (pos !== target.pos ? 1 : 0)]
    if (tier.length < 3) tier.push({ word_id, pos, en })
    if (tiers[0].length === 3) break
  }
  return shuffle([target, ...tiers.flat().slice(0, 3)])
}

export function hydrateWordWithProgress(word: LexicalWord, progress?: ProgressItem): Word {
  return {
    ...word,
    status: progress?.status ?? 'new',
    is_favorite: progress?.is_favorite ?? false,
    due_at: progress?.due_at ?? null,
    reps: progress?.reps ?? 0,
    lapses: progress?.lapses ?? 0,
  }
}

function choice(word: LexicalWord): Choice {
  return { word_id: word.id, pos: word.pos, en: word.senses[0]?.en ?? '' }
}

export function buildLocalLearnSession(userId: number, home: HomeSummary): LearnSessionResult | null {
  const deck = home.active_deck
  if (!deck?.id || !isUserProgressSynced(userId)) return null
  const pack = getCachedDeckPack(userId, deck.id)
  if (!pack || (deck.content_version !== undefined && deck.content_version !== pack.content_version)) return null

  const result: LearnSessionResult = {
    deck, hide_article_before_answer: deck.hide_article_before_answer,
    daily_new_limit: deck.daily_new_limit ?? 20, today_learned: home.today_learned ?? 0, items: [],
  }
  const remaining = Math.max(0, Math.min(home.learn_remaining, result.daily_new_limit - result.today_learned))
  if (!remaining) return result

  const words = new Map(pack.words.map(word => [word.id, word]))
  const pool = getCachedDistractorPool(userId, deck.id).map(({ word, sameDeck }) => ({
    ...choice(word), lemma: word.lemma, sameDeck,
  }))
  for (const id of pack.word_ids) {
    const progress = getCachedProgress(userId, id)
    if (progress && progress.status !== 'new') continue
    const word = words.get(id)
    if (!word) return null
    const choices = selectChoicesLocal(choice(word), word.synonyms?.map(s => s.word) ?? [], pool)
    if (choices.length < 4) return null
    result.items.push({ word: hydrateWordWithProgress(word, progress), choices })
    if (result.items.length === remaining) break
  }
  if (pack.word_ids.length && !result.items.length) return null
  return result
}

export function hydrateReviewQueueLocally(userId: number, queue: ReviewQueueResult): ReviewSessionResult | null {
  const items: ReviewSessionResult['items'] = []
  for (const { word_id, intervals } of queue.items) {
    const word = getCachedWord(userId, word_id)
    if (!word) return null
    items.push({ word: hydrateWordWithProgress(word, getCachedProgress(userId, word_id)), intervals })
  }
  return { daily_review_limit: queue.daily_review_limit, today_reviewed: queue.today_reviewed, items }
}
