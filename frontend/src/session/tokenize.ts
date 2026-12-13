export interface SentenceToken {
  text: string
  lookupToken: string | null
  highlighted: boolean
}

const word = /(?:\p{L}\.){2,}|(?:['’][tsnk](?![\p{L}\p{M}])|[\p{L}\p{N}][\p{L}\p{M}\p{N}]*)(?:[-'’‐‑][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/giu
const normalize = (text: string) => text.normalize().toLowerCase().replaceAll('’', "'")

export function tokenizeDutchSentence(sentence: string, targetForms: string[]): SentenceToken[] {
  const tokens: SentenceToken[] = []
  const phrases = targetForms.map(form => normalize(form.trim()).split(/\s+/))
  let cursor = 0
  for (const match of sentence.matchAll(word)) {
    if (cursor < match.index) {
      tokens.push({ text: sentence.slice(cursor, match.index), lookupToken: null, highlighted: false })
    }
    const text = match[0]
    tokens.push({ text, lookupToken: text, highlighted: false })
    cursor = match.index + text.length
  }
  if (cursor < sentence.length) {
    tokens.push({ text: sentence.slice(cursor), lookupToken: null, highlighted: false })
  }
  for (const [i, token] of tokens.entries()) {
    if (!token.lookupToken) continue
    for (const phrase of phrases) {
      const matches = phrase.every((part, j) => {
        const index = i + 2 * j
        return tokens[index]?.lookupToken && normalize(tokens[index].text) === part &&
          (j === 0 || !/\S/.test(tokens[index - 1].text))
      })
      if (matches) phrase.forEach((_, j) => { tokens[i + 2 * j].highlighted = true })
    }
  }
  return tokens
}
