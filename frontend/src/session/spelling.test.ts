import { afterEach, expect, it, vi } from 'vitest'
import type { LexicalWord, ProgressItem } from '../types/api'
import { getCachedActiveDeckId } from './cache'
import { getAllCachedWords, getCachedProgress } from './packStore'
import { buildSpellingHint, checkSpelling, diffSpelling, maxSpellingHints, normalizeSpelling, sampleLocalSpelling } from './spelling'

vi.mock('./cache', () => ({ getCachedActiveDeckId: vi.fn() }))
vi.mock('./packStore', () => ({ getAllCachedWords: vi.fn(), getCachedProgress: vi.fn() }))

afterEach(() => vi.resetAllMocks())

function item(lemma: string, article: string | null = null, variants: string[] = []) {
  return { lemma, article, variants }
}

it('normalizes Dutch case, spacing, apostrophes and combining marks', () => {
  expect(normalizeSpelling('  ’‘ʼT  \n CAFE\u0301 ')).toBe("'''t café")
  expect(checkSpelling('  ET\t cetera ', item('et cetera')).outcome).toBe('exact')
})

it('checks exact variants before folding accents or removing a matching article', () => {
  expect(checkSpelling('een', item('één', null, ['een']))).toMatchObject({
    outcome: 'exact', correct: true, matchedTarget: 'een',
  })
  expect(checkSpelling("'t", item('het', null, ['’t']))).toMatchObject({ outcome: 'exact', matchedTarget: '’t' })
  expect(checkSpelling('de fiets', item('fiets', 'de', ['de fiets']))).toMatchObject({ matchedTarget: 'de fiets' })
})

it.each([['café', 'cafe'], ['beëindigen', 'beeindigen'], ['Israëlisch', 'israelisch']])(
  'accepts missing accents on %s and highlights them', (lemma, input) => {
    const result = checkSpelling(input, item(lemma))
    expect(result).toMatchObject({ outcome: 'accent', correct: true, matchedTarget: lemma })
    expect(result.diff.expected.filter(c => c.status === 'missing')).toHaveLength(1)
  },
)

it.each([
  [' DE   fiets', 'de', 'exact'], ['het fiets', 'de', 'wrong'], ['de fiets', 'het', 'wrong'],
  ['de fiets', 'de/het', 'exact'], ['het fiets', 'de/het', 'exact'], ['de fiets', null, 'wrong'],
  ['fiets', 'de', 'exact'],
])('checks %s against article %s', (input, article, outcome) => {
  expect(checkSpelling(input, item('fiets', article))).toMatchObject({ outcome, correct: outcome === 'exact' })
})

it('strips allowed articles for accent checks and incorrect answer feedback', () => {
  expect(checkSpelling('het cafe', item('café', 'het')).outcome).toBe('accent')
  expect(checkSpelling('de fits', item('fiets', 'de', ['fietsje']))).toEqual({
    outcome: 'wrong', correct: false, matchedTarget: 'fiets', diff: diffSpelling('fits', 'fiets'),
  })
})

it.each([
  ['kAt', 'kot', [1], [1]], ['k😀at', 'Kat', [1], []], ['kt', 'kat', [], [1]],
  ['ab', 'ba', [0, 1], [0, 1]], ['aa', 'a', [0], []], ['', 'ij', [], [0, 1]],
] as const)('aligns %s with %s', (typed, target, wrong, missing) => {
  const wrongIndices = new Set<number>(wrong)
  const missingIndices = new Set<number>(missing)
  expect(diffSpelling(typed, target)).toEqual({
    typed: Array.from(typed, (char, i) => ({ char, status: wrongIndices.has(i) ? 'wrong' : 'match' })),
    expected: Array.from(target, (char, i) => ({ char, status: missingIndices.has(i) ? 'missing' : 'match' })),
  })
})

it.each([
  ['uitspraak', 8, 2, 'u i _ _ _ _ _ _ _'], ['T-shirt', 5, 1, 'T - _ _ _ _ _'],
  ['et cetera', 7, 3, 'e t   c _ _ _ _ _'], ['é', 0, 2, '_'], ['a.b', 1, -3, '_ . _'],
  ["'s", 0, 5, "' _"], ['ABC', 2, 20, 'A B _'], ['', 0, 0, ''],
] as const)('masks letters in %s', (lemma, max, count, hint) => {
  expect(maxSpellingHints(lemma)).toBe(max)
  expect(buildSpellingHint(lemma, count)).toBe(hint)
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

it('samples synchronously by weak, seen, active deck and remaining words', () => {
  vi.mocked(getCachedActiveDeckId).mockReturnValue(8)
  vi.mocked(getAllCachedWords).mockReturnValue([
    candidate(1), candidate(2, true), candidate(3), candidate(4, false, 'het'), candidate(5),
  ])
  vi.mocked(getCachedProgress).mockImplementation((_, id): ProgressItem | undefined => {
    if (id < 3) return
    return {
      word_id: id, status: id === 5 ? 'mastered' : 'learned', is_favorite: false, due_at: null,
      reps: 3, lapses: 3, consecutive_lapses: id === 3 ? 1 : 2, sync_seq: 10, updated_at: '2026-01-03',
    }
  })
  const items = sampleLocalSpelling(7)!
  expect(getAllCachedWords).toHaveBeenCalledWith(7, 8)
  expect(items[0]).toEqual({
    word_id: 4, lemma: 'word4', variants: [], article: 'het', syllables: null,
    pos: 'noun', en: 'meaning4', audio_word_url: '/word4',
  })
  expect(items.slice(1, 3).map(i => i.word_id).sort()).toEqual([3, 5])
  expect(items.slice(3).map(i => i.word_id)).toEqual([2, 1])
})

it('prioritizes a weak word beyond the first 250 active deck words', () => {
  const pool = Array.from({ length: 301 }, (_, i) => candidate(i + 1, true))
  vi.mocked(getAllCachedWords).mockReturnValue(pool)
  vi.mocked(getCachedProgress).mockImplementation((_, id) => id === 301
    ? { status: 'learned', consecutive_lapses: 2 } as ProgressItem : undefined)
  expect(sampleLocalSpelling(7, 1)?.[0].word_id).toBe(301)
})

it('requires five playable words or the smaller requested limit', () => {
  const absent = candidate(5)
  absent.word.audio_word_url = null
  const empty = candidate(6)
  empty.word.audio_word_url = ''
  vi.mocked(getAllCachedWords).mockReturnValue([
    absent, empty, candidate(1), candidate(2), candidate(3), candidate(4, false, null),
  ])
  expect(sampleLocalSpelling(7)).toBeNull()
  expect(getAllCachedWords).toHaveBeenCalledWith(7, 0)
  expect(sampleLocalSpelling(7, 4)?.map(i => i.word_id).sort()).toEqual([1, 2, 3, 4])
  expect(sampleLocalSpelling(7, 2)).toHaveLength(2)
})
