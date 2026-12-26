import { describe, expect, it } from 'vitest'
import {
  classifyVerbError, formatErrorDiagnostic,
} from './practice'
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
    expect(formatErrorDiagnostic('v2_order')).toBe('Verb stays in second position')
    expect(formatErrorDiagnostic('subordinate_order')).toBe('Verb moves to the end')
    expect(formatErrorDiagnostic('separable_order')).toBe('Check separable verb placement')
    expect(formatErrorDiagnostic('wrong_spelling')).toBeNull()
    expect(formatErrorDiagnostic(undefined)).toBeNull()
  })
})
