import type { ArticlePracticeItem } from '../types/api'
import { getCachedActiveDeckId } from './cache'
import { getCachedDistractorPool, getCachedProgress } from './packStore'

export function getArticleHint(lemma: string, article: 'de' | 'het'): string | null {
  const word = lemma.trim().toLowerCase()
  if (article === 'de') {
    if (word.endsWith('heid')) return 'Nouns in -heid take de'
    if (word.endsWith('ing') && !/^(ring|kring|koning|haring|honing|spring)$/.test(word)) return 'Nouns in -ing take de'
    if (word.endsWith('teit')) return 'Nouns in -teit take de'
    if (word.endsWith('schap')) return 'Nouns in -schap usually take de'
    if (/(tie|sie)$/.test(word)) return 'Nouns in -tie / -sie take de'
    if (word.endsWith('theek')) return 'Nouns in -theek take de'
    return null
  }
  if (word.endsWith('isme')) return 'Nouns in -isme take het'
  if (word.endsWith('ment')) return 'Nouns in -ment take het'
  if (word.endsWith('sel')) return 'Nouns in -sel usually take het'
  if (word.length >= 4 && /[bcdfgkmpstx]je$/.test(word)) return 'Diminutives (-tje / -je) take het'
  if (word.startsWith('ge') && word.length >= 5 && !word.endsWith('en')) {
    return 'Collective or abstract ge- nouns often take het'
  }
  return null
}

export function sampleLocalArticleSprint(userId: number, limit = 30): ArticlePracticeItem[] | null {
  const deckId = getCachedActiveDeckId(userId) ?? 0
  const tiers: ArticlePracticeItem[][] = [[], [], [], []]
  for (const { word, sameDeck } of getCachedDistractorPool(userId, deckId)) {
    if (word.article !== 'de' && word.article !== 'het') continue
    const progress = getCachedProgress(userId, word.id)
    const weak = progress?.status === 'learned' && progress.consecutive_lapses >= 2
    const tier = tiers[weak ? 0 : progress ? 1 : sameDeck ? 2 : 3]
    tier.push({
      word_id: word.id, lemma: word.lemma, syllables: word.syllables, article: word.article,
      en: word.senses[0]?.en ?? '', audio_word_url: word.audio_word_url,
    })
  }

  const items: ArticlePracticeItem[] = []
  for (const tier of tiers) {
    // Sample without replacement, shuffling only the portion needed for this sprint.
    while (tier.length && items.length < limit) {
      const index = Math.floor(Math.random() * tier.length)
      items.push(tier[index])
      tier[index] = tier[tier.length - 1]
      tier.pop()
    }
  }
  return items.length < Math.min(limit, 10) ? null : items
}
