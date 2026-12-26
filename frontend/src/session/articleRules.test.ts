import { afterEach, expect, it, vi } from 'vitest'
import type { LexicalWord, ProgressItem } from '../types/api'
import { getArticleHint, sampleLocalArticleSprint } from './articleRules'
import { getCachedActiveDeckId } from './cache'
import { getAllCachedWords, getCachedProgress } from './packStore'

vi.mock('./cache', () => ({ getCachedActiveDeckId: vi.fn() }))
vi.mock('./packStore', () => ({ getAllCachedWords: vi.fn(), getCachedProgress: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it.each([
  [' VrijHEID ', 'de', 'Nouns in -heid take de'],
  ['opleiding', 'de', 'Nouns in -ing take de'],
  ['kwaliteit', 'de', 'Nouns in -teit take de'],
  ['vriendschap', 'de', 'Nouns in -schap usually take de'],
  ['actie', 'de', 'Nouns in -tie / -sie take de'],
  ['situatie', 'de', 'Nouns in -tie / -sie take de'],
  ['discussie', 'de', 'Nouns in -tie / -sie take de'],
  ['bibliotheek', 'de', 'Nouns in -theek take de'],
  ['toerisme', 'het', 'Nouns in -isme take het'],
  ['document', 'het', 'Nouns in -ment take het'],
  ['voedsel', 'het', 'Nouns in -sel usually take het'],
  ['gedrag', 'het', 'Collective or abstract ge- nouns often take het'],
] as const)('matches a rule for %s only with its article', (lemma, article, hint) => {
  expect(getArticleHint(lemma, article)).toBe(hint)
  expect(hint).not.toContain(' · ')
  expect(getArticleHint(lemma, article === 'de' ? 'het' : 'de')).toBeNull()
})

it.each(['huisje', 'meisje', 'tafeltje', 'boompje', 'koninkje', 'mannetje'])('recognizes %s as a diminutive', lemma => {
  expect(getArticleHint(lemma, 'het')).toBe('Diminutives (-tje / -je) take het')
})

it.each([
  ['uur', 'het'], ['bestuur', 'het'], ['avontuur', 'het'], ['vuur', 'het'], ['boek', 'het'],
  ['oranje', 'het'], ['gezin', 'de'], ['geheugen', 'het'], ['landschap', 'het'],
  ['tafel', 'de'], ['ring', 'de'], ['koning', 'de'], ['', 'de'],
] as const)('avoids unsupported hints for %s', (lemma, article) => {
  expect(getArticleHint(lemma, article)).toBeNull()
})

it('matches the ge- rule independently of the de-only suffix rule', () => {
  expect(getArticleHint('gereedschap', 'het')).toBe('Collective or abstract ge- nouns often take het')
})

function candidate(id: number, sameDeck = false, article: string | null = 'de') {
  const word: LexicalWord = {
    id, lemma: 'word' + id, syllables: null, article, audio_word_url: '/word' + id,
    variants: [], is_reflexive: false, ipa: null, pos: 'noun', poses: ['noun'], plural: null,
    conjugations: null, senses: [{ pos: 'noun', nl: 'woord', en: 'meaning' + id }],
    examples: [], collocations: null, derivatives: null, morphology: null, synonyms: null,
  }
  return { word, sameDeck }
}

it('samples synchronously by seen, active deck and remaining words', () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.mocked(getCachedActiveDeckId).mockReturnValue(8)
  vi.mocked(getAllCachedWords).mockReturnValue([
    candidate(1), candidate(2, true), candidate(3), candidate(4, false, 'het'), candidate(5),
  ])
  vi.mocked(getCachedProgress).mockImplementation((_, id): ProgressItem | undefined => {
    if (id < 3) return
    return {
      word_id: id, status: id === 5 ? 'mastered' : 'learned', is_favorite: false, due_at: null,
      reps: 3, lapses: 3, sync_seq: 10, schedule_version: 2, updated_at: '2026-01-03',
    }
  })
  const items = sampleLocalArticleSprint(7, 5)!
  expect(getAllCachedWords).toHaveBeenCalledWith(7, 8)
  expect(items.find(item => item.word_id === 4)).toEqual({
    word_id: 4, lemma: 'word4', syllables: null, article: 'het', en: 'meaning4', audio_word_url: '/word4',
  })
  expect(items.slice(0, 3).map(item => item.word_id).sort()).toEqual([3, 4, 5])
  expect(items.slice(-2).map(item => item.word_id)).toEqual([2, 1])
  expect([3, 4, 5]).toContain(sampleLocalArticleSprint(7, 1)?.[0].word_id)
  expect(fetch).not.toHaveBeenCalled()
})

it('finds an unambiguous noun beyond the first 250 active deck words', () => {
  const pool = Array.from({ length: 300 }, (_, i) => candidate(i + 1, true, null))
  pool.push(candidate(301, true, 'het'))
  vi.mocked(getAllCachedWords).mockReturnValue(pool)
  expect(sampleLocalArticleSprint(7, 1)?.[0].word_id).toBe(301)
})

it('excludes missing and ambiguous articles before checking the local minimum', () => {
  const pool = Array.from({ length: 9 }, (_, i) => candidate(i + 1))
  vi.mocked(getAllCachedWords).mockReturnValue([...pool, candidate(10, true, null), candidate(11, true, 'de/het')])
  expect(sampleLocalArticleSprint(7)).toBeNull()
  expect(sampleLocalArticleSprint(7, 9)).toHaveLength(9)
  vi.mocked(getAllCachedWords).mockReturnValue([...pool, candidate(10)])
  expect(sampleLocalArticleSprint(7)).toHaveLength(10)
  vi.mocked(getAllCachedWords).mockReturnValue([])
  expect(sampleLocalArticleSprint(8, 1)).toBeNull()
  expect(getAllCachedWords).toHaveBeenLastCalledWith(8, 0)
})

it('shuffles within a tier without duplicates or mutation and caps the default sprint at 30', () => {
  const pool = Array.from({ length: 35 }, (_, i) => candidate(i + 1))
  vi.mocked(getAllCachedWords).mockReturnValue(pool)
  const random = vi.spyOn(Math, 'random').mockReturnValue(0)
  const items = sampleLocalArticleSprint(7)!
  expect(items).toHaveLength(30)
  expect(new Set(items.map(item => item.word_id)).size).toBe(30)
  expect(items[0].word_id).toBe(1)
  random.mockReturnValue(0.999)
  expect(sampleLocalArticleSprint(7, 5)?.[0].word_id).toBe(35)
  expect(pool[0].word.id).toBe(1)
  expect(pool).toHaveLength(35)
})
