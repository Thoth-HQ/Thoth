const DUTCH_ABBREVIATIONS = [
  'o.a.',
  'd.w.z.',
  'm.b.t.',
  't.a.v.',
  'z.g.n.',
  'mr.',
  'dr.',
  'prof.',
  'bijv.',
  'enz.',
  'jan.',
  'feb.',
  'mrt.',
  'apr.',
  'aug.',
  'sept.',
  'okt.',
  'nov.',
  'dec.',
]

function endsWithDutchAbbreviation(segment: string): boolean {
  const trimmed = segment.trimEnd().toLowerCase()
  for (const abbr of DUTCH_ABBREVIATIONS) {
    if (!trimmed.endsWith(abbr)) continue
    const beforeIndex = trimmed.length - abbr.length - 1
    if (beforeIndex < 0) return true
    const ch = trimmed[beforeIndex]
    if (!/[a-zà-ÿ0-9]/i.test(ch)) return true
  }
  return false
}

function rawSegment(text: string): string[] {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter('nl', { granularity: 'sentence' })
    const out: string[] = []
    for (const part of segmenter.segment(text)) {
      const clean = part.segment.trim()
      if (clean) out.push(clean)
    }
    return out
  }
  return text
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(Boolean)
}

export function segmentDutchSentences(text: string): string[] {
  const clean = text.trim()
  if (!clean) return []
  const parts = rawSegment(clean)
  if (parts.length <= 1) return parts

  const merged: string[] = []
  for (let i = 0; i < parts.length; i++) {
    let current = parts[i]
    while (i + 1 < parts.length && endsWithDutchAbbreviation(current)) {
      i++
      current = `${current} ${parts[i]}`
    }
    merged.push(current)
  }
  return merged
}

export interface SentenceToken {
  lead: string
  word: string
  trail: string
  normalized: string
  isWhitespace: boolean
  raw: string
}

export function normalizeToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^[^a-zà-ÿ]+|[^a-zà-ÿ]+$/gi, '')
}

export function tokenizeSentence(sentence: string): SentenceToken[] {
  const parts = sentence.split(/(\s+)/)
  return parts.map(raw => {
    if (/^\s+$/.test(raw)) {
      return { lead: '', word: '', trail: '', normalized: '', isWhitespace: true, raw }
    }
    const match = raw.match(/^([^a-zA-ZÀ-ÿ]*)([a-zA-ZÀ-ÿ'-]+)([^a-zA-ZÀ-ÿ]*)$/)
    if (!match) {
      return { lead: '', word: '', trail: '', normalized: '', isWhitespace: false, raw }
    }
    const [, lead, word, trail] = match
    return {
      lead,
      word,
      trail,
      normalized: normalizeToken(word),
      isWhitespace: false,
      raw,
    }
  })
}
