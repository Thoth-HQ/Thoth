import { afterEach, expect, it, vi } from 'vitest'
import type { Conjugations, LexicalWord, VerbPracticeItem } from '../types/api'
import { getCachedActiveDeckId } from './cache'
import { getAllCachedWords, getCachedProgress } from './packStore'
import { diffSpelling } from './spelling'
import {
  buildVerbCard, buildVerbSession, checkVerbAnswer, expandVerbTargets, primaryVerbTarget, sampleLocalVerbPractice,
} from './verbDrill'

vi.mock('./cache', () => ({ getCachedActiveDeckId: vi.fn() }))
vi.mock('./packStore', () => ({ getAllCachedWords: vi.fn(), getCachedProgress: vi.fn() }))
afterEach(() => vi.resetAllMocks())

function verb(forms: Partial<Conjugations> = {}): VerbPracticeItem {
  return {
    word_id: 1, lemma: 'eten', syllables: null, is_reflexive: false, en: 'to eat', audio_word_url: null,
    conjugations: {
      auxiliary: 'hebben', is_separable: false, present_sg: 'eet', past_sg: 'at', past_pl: 'aten',
      past_participle: 'gegeten', ...forms,
    },
  }
}

it('expands optional letters in full-first order and deduplicates alternatives', () => {
  expect(expandVerbTargets(' overlij(d) / overlijd / ')).toEqual(['overlijd', 'overlij'])
  expect(expandVerbTargets('a / b')).toEqual(['a', 'b'])
  expect(expandVerbTargets('a(b)  (c) d')).toEqual(['ab c d', 'ab d', 'a c d', 'a d'])
  expect(primaryVerbTarget('overlij(d) / x')).toBe('overlijd')
  expect(primaryVerbTarget(' / ')).toBe('/')
})

it.each([
  ['present_sg', 'Present', 'ik', 'eet'], ['past_sg', 'Past sg.', 'ik / hij', 'at'],
  ['past_pl', 'Past pl.', 'wij', 'aten'], ['past_participle', 'Participle', 'ik heb', 'gegeten'],
] as const)('builds %s', (tense, label, cue, expected) => {
  const item = verb()
  expect(buildVerbCard(item, tense)).toEqual({ item, tense, label, cue, expected })
})

it('reshuffles each weighted block while retaining item order', () => {
  const items = Array.from({ length: 12 }, (_, word_id) => ({ ...verb(), word_id }))
  const rng = vi.fn(() => 0)
  const cards = buildVerbSession(items, rng)
  expect(rng).toHaveBeenCalledTimes(10)
  const cycle = ['past_participle', 'past_pl', 'present_sg', 'past_sg', 'past_participle', 'past_sg']
  expect(cards.map(c => c.tense)).toEqual([...cycle, ...cycle])
  expect(cards.map(c => c.item)).toEqual(items)
  expect(buildVerbSession([], rng)).toEqual([])
})

it.each([
  ['present_sg', 'eet'], ['present_sg', ' IK   eet '], ['past_sg', 'ik at'], ['past_sg', 'hij at'],
  ['past_sg', 'zij at'], ['past_pl', 'wij aten'], ['past_pl', 'we aten'],
  ['past_participle', 'ik heb gegeten'], ['past_participle', 'heb gegeten'],
] as const)('accepts %s answer %s', (tense, input) => {
  expect(checkVerbAnswer(input, buildVerbCard(verb(), tense))).toMatchObject({ correct: true, outcome: 'exact' })
})

it('accepts only compatible auxiliaries and pronouns', () => {
  const zijn = buildVerbCard(verb({ auxiliary: 'zijn', past_participle: 'gegaan' }), 'past_participle')
  expect(zijn.cue).toBe('ik ben')
  expect(checkVerbAnswer('ik ben gegaan', zijn).correct).toBe(true)
  expect(checkVerbAnswer('heb gegaan', zijn).correct).toBe(false)
  const both = buildVerbCard(verb({ auxiliary: 'hebben/zijn', past_participle: 'gelopen' }), 'past_participle')
  expect(both.cue).toBe('ik heb / ben')
  for (const prefix of ['ik heb', 'heb', 'ik ben', 'ben']) {
    expect(checkVerbAnswer(prefix + ' gelopen', both).correct).toBe(true)
  }
  expect(checkVerbAnswer('ik ben gegeten', buildVerbCard(verb(), 'past_participle')).correct).toBe(false)
  expect(checkVerbAnswer('hij eet', buildVerbCard(verb(), 'present_sg')).correct).toBe(false)
})

it('handles separable forms and prefers exact alternatives over accent matches', () => {
  const present = (present_sg: string) => buildVerbCard(verb({ present_sg }), 'present_sg')
  expect(checkVerbAnswer('ik bel  op', present('bel op')).outcome).toBe('exact')
  expect(checkVerbAnswer('ik over lij', present('overlij(d)')).correct).toBe(false)
  expect(checkVerbAnswer('ik overlij', present('overlij(d)')).matchedTarget).toBe('overlij')
  expect(checkVerbAnswer('creeer', present('creëer'))).toMatchObject({ outcome: 'accent', correct: true })
  expect(checkVerbAnswer('creeer', present('creëer / creeer'))).toMatchObject({
    outcome: 'exact', matchedTarget: 'creeer',
  })
  expect(checkVerbAnswer('ik overlix', present('overlij(d) / x'))).toEqual({
    outcome: 'wrong', correct: false, matchedTarget: 'overlijd', diff: diffSpelling('overlix', 'overlijd'),
  })
})

function candidate(id: number, sameDeck = false) {
  const word: LexicalWord = {
    id, lemma: 'wagen', syllables: null, is_reflexive: false, audio_word_url: null,
    pos: 'noun', poses: ['noun', 'verb'], article: 'de', plural: null, ipa: null, variants: [],
    conjugations: verb().conjugations, examples: [], collocations: null, derivatives: null,
    morphology: null, synonyms: null,
    senses: [{ pos: 'noun', nl: '', en: 'car' }, { pos: 'verb', nl: '', en: 'to risk' }],
  }
  return { word, sameDeck }
}

it('prioritizes seen, active deck and other verbs without replacement', () => {
  vi.mocked(getCachedActiveDeckId).mockReturnValue(8)
  vi.mocked(getAllCachedWords).mockReturnValue([
    candidate(1), candidate(2, true), candidate(3), candidate(4), candidate(5),
  ])
  vi.mocked(getCachedProgress).mockImplementation((_, id) => id < 3 ? undefined : {
    word_id: id, status: id === 5 ? 'mastered' : 'learned',
    reps: 3, lapses: 2, is_favorite: false, due_at: null, sync_seq: 1, schedule_version: 2, updated_at: '',
  })
  const items = sampleLocalVerbPractice(7)!
  expect(getAllCachedWords).toHaveBeenCalledWith(7, 8)
  expect(getCachedProgress).toHaveBeenCalledWith(7, 4)
  expect(items.find(item => item.word_id === 4)).toMatchObject({ word_id: 4, lemma: 'wagen', en: 'to risk', audio_word_url: null })
  expect(items.slice(0, 3).map(i => i.word_id).sort()).toEqual([3, 4, 5])
  expect(items.slice(3).map(i => i.word_id)).toEqual([2, 1])
  expect([3, 4, 5]).toContain(sampleLocalVerbPractice(7, 1)?.[0].word_id)
})

it('finds a complete verb beyond the first 250 active deck words', () => {
  const pool = Array.from({ length: 301 }, (_, i) => candidate(i + 1, true))
  for (const { word } of pool.slice(0, 300)) word.conjugations = null
  vi.mocked(getAllCachedWords).mockReturnValue(pool)
  expect(sampleLocalVerbPractice(7, 1)?.[0].word_id).toBe(301)
})

it('requires five complete verbs or the smaller requested limit', () => {
  const pool = Array.from({ length: 9 }, (_, i) => candidate(i))
  pool[0].word.conjugations = null
  pool[1].word.conjugations!.present_sg = ''
  pool[2].word.conjugations!.past_sg = ' '
  pool[3].word.conjugations!.past_pl = ''
  pool[4].word.conjugations!.past_participle = ''
  vi.mocked(getAllCachedWords).mockReturnValue(pool)
  expect(sampleLocalVerbPractice(7)).toBeNull()
  expect(getAllCachedWords).toHaveBeenCalledWith(7, 0)
  expect(sampleLocalVerbPractice(7, 4)?.map(i => i.word_id).sort()).toEqual([5, 6, 7, 8])
})
