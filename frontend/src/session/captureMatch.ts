import { ApiError, matchCaptureWords } from '../api/client'
import type { CaptureWord } from '../types/api'
import { getAllCachedWords, getCachedProgress, hydratePackStore } from './packStore'
import { tokenizeDutchSentence } from './tokenize'

const normalize = (text: string) => text.normalize().toLowerCase().replaceAll('’', "'")

export async function matchText(userId: number, text: string): Promise<CaptureWord[]> {
  if (!text.trim()) return []
  if (navigator.onLine !== false) {
    try {
      return (await matchCaptureWords(text)).words
    } catch (error) {
      if (!(error instanceof ApiError && error.isNetwork)) throw error
    }
  }
  await hydratePackStore(userId)
  const tokens = new Map<string, { surface_form: string; context_sentence: string }>()
  for (const line of text.split('\n')) {
    for (const token of tokenizeDutchSentence(line, [])) {
      if (!token.lookupToken) continue
      const key = normalize(token.text)
      if (!tokens.has(key)) tokens.set(key, { surface_form: token.text, context_sentence: line.slice(0, 500) })
    }
  }
  const matches: CaptureWord[] = []
  for (const { word } of getAllCachedWords(userId)) {
    const forms = [word.lemma, ...word.variants, word.plural]
    const hit = forms.find(form => form && tokens.has(normalize(form)))
    if (!hit) continue
    matches.push({
      ...tokens.get(normalize(hit))!, word_id: word.id, lemma: word.lemma, in_words: true,
      article: word.article, pos: word.pos, en: word.senses[0]?.en ?? '', zh: word.senses[0]?.zh, added_deck_id: null,
      status: getCachedProgress(userId, word.id)?.status ?? 'new',
    })
  }
  return matches.sort((a, b) => Number(b.status === 'new') - Number(a.status === 'new')).slice(0, 80)
}
