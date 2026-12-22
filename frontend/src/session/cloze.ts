import type { ClozeBlank } from '../types/api'
import { normalizeSpelling, stripDiacritics } from './spelling'

export type ClozeSegment =
  | { kind: 'text'; text: string }
  | { kind: 'blank'; index: number; blank: ClozeBlank }

export interface ClozeBlankResult {
  index: number
  blank: ClozeBlank
  typed: string
  correct: boolean
  accentOnly: boolean
}

export interface ClozeCheckResult {
  correct: boolean
  accentOnly: boolean
  results: ClozeBlankResult[]
  errorCode: string | undefined
}

export function sliceClozeSegments(nl: string, blanks: readonly ClozeBlank[]): ClozeSegment[] {
  const runes = Array.from(nl)
  const valid = blanks
    .map((blank, index) => ({ blank, index }))
    .filter(({ blank }) => blank.start >= 0 && blank.end > blank.start && blank.end <= runes.length)
    .sort((a, b) => a.blank.start - b.blank.start)

  const segments: ClozeSegment[] = []
  let cursor = 0
  for (const { blank, index } of valid) {
    if (blank.start < cursor) continue
    if (blank.start > cursor) {
      segments.push({ kind: 'text', text: runes.slice(cursor, blank.start).join('') })
    }
    segments.push({ kind: 'blank', index, blank })
    cursor = blank.end
  }
  if (cursor < runes.length) {
    segments.push({ kind: 'text', text: runes.slice(cursor).join('') })
  }
  return segments
}

export function checkClozeAnswers(inputs: readonly string[], blanks: readonly ClozeBlank[]): ClozeCheckResult {
  const results: ClozeBlankResult[] = blanks.map((blank, index) => {
    const raw = inputs[index] ?? ''
    const typed = normalizeSpelling(raw)
    const expected = normalizeSpelling(blank.answer)
    if (typed && typed === expected) {
      return { index, blank, typed: raw, correct: true, accentOnly: false }
    }
    if (typed && stripDiacritics(typed) === stripDiacritics(expected)) {
      return { index, blank, typed: raw, correct: true, accentOnly: true }
    }
    return { index, blank, typed: raw, correct: false, accentOnly: false }
  })

  const correct = results.length > 0 && results.every(r => r.correct)
  const accentOnly = correct && results.some(r => r.accentOnly)
  let errorCode: string | undefined
  if (!correct) {
    const missedParticle = results.some(r => r.blank.kind === 'particle' && !r.correct)
    const passedStem = results.some(r => r.blank.kind === 'stem' && r.correct)
    errorCode = missedParticle && passedStem ? 'missing_particle' : 'wrong_cloze'
  }
  return { correct, accentOnly, results, errorCode }
}

const isWordChar = (ch: string) => /[\p{L}\p{N}]/u.test(ch)

function findRuneSpan(original: string[], lower: string[], form: string, from: number, kind: string): ClozeBlank | null {
  const needle = Array.from(form.trim().toLocaleLowerCase('nl'))
  if (!needle.length) return null
  for (let i = from; i + needle.length <= lower.length; i++) {
    const end = i + needle.length
    const leftOk = i === 0 || !isWordChar(lower[i - 1])
    const rightOk = end === lower.length || !isWordChar(lower[end])
    if (!leftOk || !rightOk) continue
    let match = true
    for (let j = 0; j < needle.length; j++) {
      if (lower[i + j] !== needle[j]) {
        match = false
        break
      }
    }
    if (match) {
      return { start: i, end, answer: original.slice(i, end).join(''), kind }
    }
  }
  return null
}

export function buildAlternateClozeBlanks(
  nl: string,
  targetForms: readonly string[],
  lemma: string,
  separablePrefix?: string,
): ClozeBlank[] | null {
  const original = Array.from(nl)
  const lower = original.map(ch => ch.toLocaleLowerCase('nl'))
  if (targetForms.length > 0) {
    const blanks: ClozeBlank[] = []
    let from = 0
    for (const form of targetForms) {
      const span = findRuneSpan(original, lower, form, from, 'target')
      if (!span) return null
      blanks.push(span)
      from = span.end
    }
    if (
      blanks.length === 2 &&
      separablePrefix &&
      blanks[1].answer.toLocaleLowerCase('nl') === separablePrefix.toLocaleLowerCase('nl')
    ) {
      blanks[0].kind = 'stem'
      blanks[1].kind = 'particle'
    }
    return blanks
  }
  if (!lemma.trim()) return null
  const single = findRuneSpan(original, lower, lemma, 0, 'target')
  return single ? [single] : null
}
