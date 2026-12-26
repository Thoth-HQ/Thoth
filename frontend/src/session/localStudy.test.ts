import { beforeEach, expect, it, vi } from 'vitest'
import type { DeckPack, HomeSummary, IntervalsPreview, LexicalWord, ProgressItem } from '../types/api'
import { buildLocalLearnSession, hydrateReviewQueueLocally, hydrateWordWithProgress, selectChoicesLocal } from './localStudy'
import * as store from './packStore'

vi.mock('./packStore', () => ({
  getCachedDeckPack: vi.fn(), getCachedWord: vi.fn(), getCachedProgress: vi.fn(),
  getCachedDistractorPool: vi.fn(), isUserProgressSynced: vi.fn(),
}))

const target = { word_id: 1, pos: 'verb', en: 'answer' }
function candidate(id: number, sameDeck = true, pos = 'verb', lemma = 'word' + id) {
  return { word_id: id, pos, en: 'meaning' + id, lemma, sameDeck }
}
const words: LexicalWord[] = [1, 2, 3, 4, 5].map(id => ({
  id, lemma: 'word' + id, syllables: null, variants: [], is_reflexive: false, ipa: null,
  pos: 'verb', poses: ['verb'], article: null, plural: null, conjugations: null,
  senses: [{ pos: 'verb', nl: 'woord', en: 'meaning' + id }], examples: [],
  collocations: null, derivatives: null, morphology: null, synonyms: null, audio_word_url: null,
}))
const pack: DeckPack = {
  deck_id: 7, slug: 'core', content_version: 2, schema_version: 1,
  words, word_ids: [4, 3, 2, 1, 5], sections: {},
}
const home: HomeSummary = {
  session_version: 8,
  active_deck: {
    id: 7, slug: 'core', name: 'Core', daily_new_limit: 4,
    hide_article_before_answer: true, content_version: 2,
  },
  learn_remaining: 5, today_learned: 2, review_due: 0, today_reviewed: 0, checked_in_today: true, streak_days: 1,
}
const learned: ProgressItem = {
  word_id: 4, status: 'learned', is_favorite: true, reps: 3, lapses: 1,
  due_at: '2026-03-05', sync_seq: 10, schedule_version: 2, updated_at: '2026-03-01',
}

beforeEach(() => {
  vi.mocked(store.getCachedDeckPack).mockReturnValue(pack)
  vi.mocked(store.getCachedWord).mockImplementation((_, id) => words.find(word => word.id === id))
  vi.mocked(store.isUserProgressSynced).mockReturnValue(true)
  vi.mocked(store.getCachedProgress).mockImplementation((_, id) => id === 4 ? learned : undefined)
  vi.mocked(store.getCachedDistractorPool).mockReturnValue(words.map(word => ({ word, sameDeck: true })))
})

it('prioritizes deck membership before POS and strips candidate metadata', () => {
  const pool = [candidate(5, false, 'noun'), candidate(2), candidate(4, false), candidate(3, true, 'noun')]
  const choices = selectChoicesLocal(target, [], pool)
  expect(choices.map(c => c.word_id).sort()).toEqual([1, 2, 3, 4])
  expect(choices).toContainEqual({ word_id: 2, pos: 'verb', en: 'meaning2' })
  expect(pool.map(c => c.word_id)).toEqual([5, 2, 4, 3])
  const best = selectChoicesLocal(target, [], [...pool, candidate(6), candidate(7)])
  expect(best.map(c => c.word_id).sort()).toEqual([1, 2, 6, 7])
})

it('excludes the target, empty English senses and normalized reflexive synonyms', () => {
  const choices = selectChoicesLocal(target, [' ZICH WASSEN ', 'kleden (zich)', 'Zich haasten (zich)'], [
    candidate(1), candidate(2, true, 'verb', 'Wassen'), candidate(3, false, 'verb', 'kleden'),
    candidate(4, false, 'verb', 'haasten'), candidate(5, false, 'verb', 'zich wassen'),
    { ...candidate(6), en: '' }, candidate(7, false, 'noun'),
  ])
  expect(choices.map(c => c.word_id).sort()).toEqual([1, 7])
})

it('keeps distinct normalized POS and meaning pairs, preferring the active deck for duplicates', () => {
  const choices = selectChoicesLocal(target, [], [
    { ...candidate(2, true, ' VERB '), en: ' Answer ' },
    { ...candidate(3, false, 'Verb'), en: ' MEANING4 ' },
    candidate(4), { ...candidate(5, true, 'noun'), en: 'answer' }, candidate(6, false, 'noun'),
  ])
  expect(choices.map(c => c.word_id).sort()).toEqual([1, 4, 5, 6])
})

it('skips repeated glosses with collapsed internal whitespace and fills from the next tier', () => {
  const duplicates = [
    { ...candidate(2), en: 'give up' },
    { ...candidate(3), en: ' give   up ' },
    { ...candidate(4), pos: ' verb ', en: 'give\tup' },
  ]
  const choices = selectChoicesLocal(target, [], [...duplicates, candidate(5, false), candidate(6, false)])
  expect(choices.map(c => c.en.trim().replace(/\s+/g, ' ').toLowerCase()).sort()).toEqual([
    'answer', 'give up', 'meaning5', 'meaning6',
  ])
})

it('combines lexical data with only the progress fields exposed by Word', () => {
  expect(hydrateWordWithProgress(words[0])).toEqual({
    ...words[0], status: 'new', reps: 0, lapses: 0, due_at: null, is_favorite: false,
  })
  expect(hydrateWordWithProgress(words[3], learned)).toEqual({
    ...words[3], status: 'learned', reps: 3, lapses: 1, due_at: learned.due_at, is_favorite: true,
  })
})

it('follows word_ids, skips learned and mastered words, and caps the global daily limit', () => {
  vi.mocked(store.getCachedProgress).mockImplementation((_, id) => {
    if (id === 4) return learned
    if (id === 3) return { ...learned, word_id: 3, status: 'mastered' }
    if (id === 2) return { ...learned, word_id: 2, status: 'new' }
  })
  const session = buildLocalLearnSession(1, home)!
  expect(session.items.map(item => item.word.id)).toEqual([2, 1])
  expect(session.items[0].word.is_favorite).toBe(true)
  expect(session.items.every(item => item.choices.length === 4)).toBe(true)
  expect(buildLocalLearnSession(1, { ...home, learn_remaining: 1 })?.items).toHaveLength(1)
  expect(buildLocalLearnSession(1, { ...home, today_learned: 5 })).toEqual({
    deck: home.active_deck, deck_id: 7, session_version: 8, hide_article_before_answer: true, daily_new_limit: 4, today_learned: 5, items: [],
  })
})

it('accepts a partially exhausted deck and rejects a conflicting nonzero home count', () => {
  vi.mocked(store.getCachedProgress).mockImplementation((_, id) => id === 5 ? undefined : learned)
  expect(buildLocalLearnSession(1, home)?.items).toHaveLength(1)
  vi.mocked(store.getCachedProgress).mockReturnValue(learned)
  expect(buildLocalLearnSession(1, home)).toBeNull()
})

it('falls back for incomplete, unsynced or mismatched local data', () => {
  vi.mocked(store.isUserProgressSynced).mockReturnValueOnce(false)
  expect(buildLocalLearnSession(1, home)).toBeNull()
  vi.mocked(store.getCachedDeckPack).mockReturnValueOnce(undefined)
  expect(buildLocalLearnSession(1, home)).toBeNull()
  vi.mocked(store.getCachedDeckPack).mockReturnValueOnce({ ...pack, content_version: 1 })
  expect(buildLocalLearnSession(1, home)).toBeNull()
  vi.mocked(store.getCachedDistractorPool).mockReturnValueOnce([])
  expect(buildLocalLearnSession(1, home)).toBeNull()
})

it('preserves server intervals and queue order, rejecting a missing word anywhere in the queue', () => {
  const intervals = { good: { label: '2d' } } as IntervalsPreview
  const queue = { today_reviewed: 1, items: [{ word_id: 4, schedule_version: 3, intervals }, { word_id: 1, schedule_version: 3, intervals }] }
  const session = hydrateReviewQueueLocally(1, queue)!
  expect(session.items.map(item => item.word.id)).toEqual([4, 1])
  expect(session.items[0].word.status).toBe('learned')
  expect(session.items[0].schedule_version).toBe(3)
  expect(session.items[0].intervals).toBe(intervals)
  expect(session.today_reviewed).toBe(1)
  queue.items.push({ word_id: 99, schedule_version: 3, intervals })
  expect(hydrateReviewQueueLocally(1, queue)).toBeNull()
})

it('retains Chinese distractors while accepting English-only packs', () => {
  const choices = selectChoicesLocal({ ...target, zh: '回答' }, [], [
    { ...candidate(2), zh: '学习' }, candidate(3), candidate(4),
  ])
  expect(choices).toHaveLength(4)
  expect(choices.find(choice => choice.word_id === 2)?.zh).toBe('学习')
  expect(choices.find(choice => choice.word_id === 3)?.en).toBe('meaning3')
})
