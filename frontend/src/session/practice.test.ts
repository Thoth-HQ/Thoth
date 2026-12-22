import { describe, expect, it } from 'vitest'
import {
  buildArticleAttempt, buildClozeAttempt, buildGrammarAttempt, buildSpellingAttempt, buildVerbAttempt,
  clampDurationMs, classifyVerbError, formatErrorDiagnostic,
} from './practice'
import { getGrammarPack } from './grammar'
import { buildVerbCard } from './verbDrill'

const separableVerb = {
  word_id: 20,
  lemma: 'opbellen',
  syllables: 'op·bel·len',
  is_reflexive: false,
  en: 'to phone',
  audio_word_url: null,
  conjugations: {
    is_separable: true,
    auxiliary: 'hebben' as const,
    present_sg: 'bel op',
    past_sg: 'belde op',
    past_pl: 'belden op',
    past_participle: 'opgebeld',
  },
}

const zijnVerb = {
  ...separableVerb,
  word_id: 22,
  lemma: 'gaan',
  conjugations: {
    is_separable: false,
    auxiliary: 'zijn' as const,
    present_sg: 'ga',
    past_sg: 'ging',
    past_pl: 'gingen',
    past_participle: 'gegaan',
  },
}

describe('clampDurationMs', () => {
  it('clamps to integer 0..600000 and handles undefined/NaN', () => {
    expect(clampDurationMs(undefined)).toBeUndefined()
    expect(clampDurationMs(Number.NaN)).toBeUndefined()
    expect(clampDurationMs(-50)).toBe(0)
    expect(clampDurationMs(123.6)).toBe(124)
    expect(clampDurationMs(900_000)).toBe(600_000)
  })
})

describe('classifyVerbError', () => {
  it('classifies missing separable particle and wrong auxiliary', () => {
    const pastSg = buildVerbCard(separableVerb, 'past_sg')
    expect(classifyVerbError('belde', pastSg, false)).toBe('missing_particle')
    expect(classifyVerbError('ik belde', pastSg, false)).toBe('missing_particle')
    expect(classifyVerbError('belde', pastSg, true)).toBe('wrong_conjugation')
    expect(classifyVerbError('bellen', pastSg, false)).toBe('wrong_conjugation')

    const participleZijn = buildVerbCard(zijnVerb, 'past_participle')
    expect(classifyVerbError('ik heb gegaan', participleZijn, false)).toBe('wrong_auxiliary')
    expect(classifyVerbError('heb gegaan', participleZijn, false)).toBe('wrong_auxiliary')

    const participleHebben = buildVerbCard(separableVerb, 'past_participle')
    expect(classifyVerbError('ik ben opgebeld', participleHebben, false)).toBe('wrong_auxiliary')
    expect(classifyVerbError('ben opgebeld', participleHebben, false)).toBe('wrong_auxiliary')
  })

  it('formats concise diagnostics for specific error codes only', () => {
    expect(formatErrorDiagnostic('missing_particle')).toBe('Missing particle')
    expect(formatErrorDiagnostic('wrong_auxiliary')).toBe('Wrong auxiliary')
    expect(formatErrorDiagnostic('wrong_article')).toBe('Wrong article')
    expect(formatErrorDiagnostic('v2_order')).toBe('Verb stays in second position')
    expect(formatErrorDiagnostic('subordinate_order')).toBe('Verb moves to the end')
    expect(formatErrorDiagnostic('separable_order')).toBe('Check separable verb placement')
    expect(formatErrorDiagnostic('wrong_spelling')).toBeNull()
    expect(formatErrorDiagnostic(undefined)).toBeNull()
  })
})

describe('attempt builders', () => {
  it('builds canonical payloads matching backend contracts', () => {
    expect(buildArticleAttempt(
      { word_id: 1, lemma: 'fiets', syllables: null, article: 'de', en: 'bike', audio_word_url: null },
      { correct: false, hintUsed: false, revealed: false, errorCode: 'wrong_article', durationMs: 420.4 },
    )).toEqual({
      target_kind: 'word',
      target_key: 'word:fiets',
      word_id: 1,
      skill: 'article',
      exercise_type: 'choice',
      prompt_hash: 'article:1:fiets',
      correct: false,
      hint_used: false,
      error_code: 'wrong_article',
      duration_ms: 420,
      sample_prompt: { lemma: 'fiets', article: 'de', en: 'bike', syllables: null },
    })

    expect(buildSpellingAttempt(
      { word_id: 2, lemma: 'café', variants: [], syllables: 'ca·fé', article: 'het', pos: 'noun', en: 'cafe', audio_word_url: '' },
      { correct: true, hintUsed: true, revealed: false, errorCode: 'wrong_spelling', durationMs: 1000 },
    )).toMatchObject({
      target_kind: 'word',
      target_key: 'word:café',
      skill: 'spelling',
      exercise_type: 'typing',
      correct: true,
      hint_used: true,
      error_code: undefined,
    })

    const card = buildVerbCard(separableVerb, 'past_sg')
    expect(buildVerbAttempt(card, { correct: false, hintUsed: false, revealed: false, errorCode: 'missing_particle' })).toEqual({
      target_kind: 'form',
      target_key: 'form:opbellen:past_sg',
      word_id: 20,
      skill: 'conjugation',
      exercise_type: 'typing',
      prompt_hash: 'conjugation:20:past_sg',
      correct: false,
      hint_used: false,
      error_code: 'missing_particle',
      duration_ms: undefined,
      sample_prompt: {
        tense: 'past_sg',
        label: 'Past sg.',
        cue: 'ik / hij',
        expected: 'belde op',
        is_reflexive: false,
        syllables: 'op·bel·len',
        conjugations: separableVerb.conjugations,
      },
    })

    expect(buildClozeAttempt({
      source_type: 'capture',
      source_id: 5,
      word_id: null,
      target_kind: 'phrase',
      target_key: 'phrase:abc',
      lemma: 'bestellen',
      article: null,
      en: 'to order',
      nl: 'Ik bestel koffie.',
      blanks: [{ start: 3, end: 9, answer: 'bestel', kind: 'target' }],
      audio_url: null,
      prompt_hash: 'hash-1',
      degraded_single_blank: false,
    }, { correct: false, hintUsed: false, revealed: false, errorCode: 'wrong_cloze' })).toMatchObject({
      target_kind: 'phrase',
      target_key: 'phrase:abc',
      word_id: undefined,
      skill: 'cloze',
      exercise_type: 'cloze',
      prompt_hash: 'hash-1',
      error_code: 'wrong_cloze',
    })

    const v2Item = getGrammarPack('v2').items[0]
    expect(buildGrammarAttempt(v2Item, { correct: false, hintUsed: true, revealed: false, durationMs: 550 })).toEqual({
      target_kind: 'grammar',
      target_key: 'grammar:nl.v2.time_fronting',
      word_id: undefined,
      skill: 'word_order',
      exercise_type: 'token_order',
      prompt_hash: 'v2-time-1',
      correct: false,
      hint_used: true,
      error_code: 'v2_order',
      duration_ms: 550,
      sample_prompt: {
        id: v2Item.id,
        pack_id: v2Item.pack_id,
        rule_label: v2Item.rule_label,
        en: v2Item.en,
        starts_with: v2Item.starts_with,
        tokens: v2Item.tokens,
        accepted: v2Item.accepted,
        punctuation: v2Item.punctuation,
        rule_hint: v2Item.rule_hint,
        error_code: v2Item.error_code,
      },
    })
  })
})
