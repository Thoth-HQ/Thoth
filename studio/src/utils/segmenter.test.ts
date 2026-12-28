import { describe, expect, it } from 'vitest'
import { normalizeToken, segmentDutchSentences, tokenizeSentence } from './segmenter.ts'

describe('segmentDutchSentences', () => {
  it('splits multiple standard Dutch sentences', () => {
    const text =
      'De regering neemt nieuwe maatregelen. Gemeenten krijgen extra geld! Is dat genoeg?'
    expect(segmentDutchSentences(text)).toEqual([
      'De regering neemt nieuwe maatregelen.',
      'Gemeenten krijgen extra geld!',
      'Is dat genoeg?',
    ])
  })

  it('does not split after Dutch abbreviations o.a., d.w.z., 24 dec., and dr.', () => {
    const cases = [
      'Het plan raakt o.a. Amsterdam en Utrecht.',
      'De regel geldt voor iedereen, d.w.z. ook voor studenten.',
      'Op 24 dec. viel er sneeuw in het noorden.',
      'Volgens dr. Jansen is de maatregel nodig.',
      'Prof. De Vries sprak met mr. Bakker over bijv. nieuwe woningen.',
    ]
    for (const input of cases) {
      expect(segmentDutchSentences(input)).toEqual([input])
    }
  })

  it('keeps abbreviations intact inside multi-sentence paragraphs', () => {
    const text =
      'Volgens dr. Jansen wordt het op 24 dec. kouder. Gemeenten nemen o.a. extra maatregelen.'
    expect(segmentDutchSentences(text)).toEqual([
      'Volgens dr. Jansen wordt het op 24 dec. kouder.',
      'Gemeenten nemen o.a. extra maatregelen.',
    ])
  })

  it('handles single headings and empty strings cleanly', () => {
    expect(segmentDutchSentences('Nieuwe maatregelen')).toEqual(['Nieuwe maatregelen'])
    expect(segmentDutchSentences('   ')).toEqual([])
  })
})

describe('tokenizeSentence & normalizeToken', () => {
  it('preserves punctuation around Dutch words', () => {
    const tokens = tokenizeSentence('De "maatregelen", zei hij.')
    const words = tokens.filter(tok => tok.word).map(tok => tok.normalized)
    expect(words).toEqual(['de', 'maatregelen', 'zei', 'hij'])
    expect(normalizeToken('(vergunningen).')).toBe('vergunningen')
  })
})
