import { describe, expect, it } from 'vitest'
import { buildAlternateClozeBlanks, checkClozeAnswers, sliceClozeSegments } from './cloze'

describe('sliceClozeSegments', () => {
  it('slices UTF-8 code points accurately around multi-byte Dutch accents', () => {
    const nl = 'Één café in de buurt.'
    const segments = sliceClozeSegments(nl, [
      { start: 0, end: 3, answer: 'Één', kind: 'target' },
      { start: 4, end: 8, answer: 'café', kind: 'target' },
    ])
    expect(segments).toEqual([
      { kind: 'blank', index: 0, blank: { start: 0, end: 3, answer: 'Één', kind: 'target' } },
      { kind: 'text', text: ' ' },
      { kind: 'blank', index: 1, blank: { start: 4, end: 8, answer: 'café', kind: 'target' } },
      { kind: 'text', text: ' in de buurt.' },
    ])
  })
})

describe('checkClozeAnswers', () => {
  const separable = [
    { start: 3, end: 6, answer: 'bel', kind: 'stem' },
    { start: 10, end: 12, answer: 'op', kind: 'particle' },
  ]

  it('passes exact and accent-tolerant answers and detects missing particles', () => {
    expect(checkClozeAnswers(['bel', 'op'], separable)).toMatchObject({
      correct: true,
      accentOnly: false,
      errorCode: undefined,
    })

    expect(checkClozeAnswers(['een', 'cafe'], [
      { start: 0, end: 3, answer: 'één', kind: 'target' },
      { start: 4, end: 8, answer: 'café', kind: 'target' },
    ])).toMatchObject({
      correct: true,
      accentOnly: true,
      errorCode: undefined,
    })

    expect(checkClozeAnswers(['bel', 'uit'], separable)).toMatchObject({
      correct: false,
      errorCode: 'missing_particle',
    })

    expect(checkClozeAnswers(['belt', 'op'], separable)).toMatchObject({
      correct: false,
      errorCode: 'wrong_cloze',
    })
  })
})

describe('buildAlternateClozeBlanks', () => {
  it('matches target forms sequentially with optional separable labeling', () => {
    const blanks = buildAlternateClozeBlanks('Ik bel je op.', ['bel', 'op'], 'opbellen', 'op')
    expect(blanks).toEqual([
      { start: 3, end: 6, answer: 'bel', kind: 'stem' },
      { start: 10, end: 12, answer: 'op', kind: 'particle' },
    ])

    expect(buildAlternateClozeBlanks('Één café.', ['één', 'café'], '')).toEqual([
      { start: 0, end: 3, answer: 'Één', kind: 'target' },
      { start: 4, end: 8, answer: 'café', kind: 'target' },
    ])

    expect(buildAlternateClozeBlanks('Geen match hier.', [], 'fiets')).toBeNull()
  })
})
