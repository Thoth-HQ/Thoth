import type { VerbPracticeItem } from '../types/api'
import { getCachedActiveDeckId } from './cache'
import { getCachedDistractorPool, getCachedProgress } from './packStore'
import { diffSpelling, normalizeSpelling, stripDiacritics, type SpellingCheckResult } from './spelling'

export type VerbTense = 'present_sg' | 'past_sg' | 'past_pl' | 'past_participle'

export interface VerbDrillCard {
  item: VerbPracticeItem
  tense: VerbTense
  label: string
  cue: string
  expected: string
}

export function expandVerbTargets(expected: string): string[] {
  const targets = new Set<string>()
  for (const part of expected.split('/')) {
    const pieces = part.split(/\(([^()]+)\)/)
    let forms = [pieces[0]]
    for (let i = 1; i < pieces.length; i += 2) {
      forms = forms.flatMap(form => [form + pieces[i] + pieces[i + 1], form + pieces[i + 1]])
    }
    for (const form of forms) {
      const target = form.trim().replace(/\s+/g, ' ')
      if (target) targets.add(target)
    }
  }
  return [...targets]
}

export function primaryVerbTarget(expected: string): string {
  return expandVerbTargets(expected)[0] ?? expected.trim()
}

const labels = {
  present_sg: 'Present', past_sg: 'Past sg.', past_pl: 'Past pl.', past_participle: 'Participle',
}

export function buildVerbCard(item: VerbPracticeItem, tense: VerbTense): VerbDrillCard {
  const { auxiliary } = item.conjugations
  const cues = {
    present_sg: 'ik', past_sg: 'ik / hij', past_pl: 'wij',
    past_participle: auxiliary === 'zijn' ? 'ik ben' : auxiliary === 'hebben/zijn' ? 'ik heb / ben' : 'ik heb',
  }
  return { item, tense, label: labels[tense], cue: cues[tense], expected: item.conjugations[tense] }
}

function shuffle<T>(values: T[], rng: () => number) {
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[values[i], values[j]] = [values[j], values[i]]
  }
  return values
}

export function buildVerbSession(items: VerbPracticeItem[], rng: () => number = Math.random): VerbDrillCard[] {
  const block: VerbTense[] = ['past_sg', 'past_participle', 'past_pl', 'present_sg', 'past_sg', 'past_participle']
  let schedule: VerbTense[] = []
  return items.map((item, index) => {
    const slot = index % block.length
    if (!slot) schedule = shuffle([...block], rng)
    return buildVerbCard(item, schedule[slot])
  })
}

function prefixes({ tense, item }: VerbDrillCard): string[] {
  switch (tense) {
    case 'present_sg': return ['ik ']
    case 'past_sg': return ['ik ', 'hij ', 'zij ']
    case 'past_pl': return ['wij ', 'we ']
    case 'past_participle': {
      const { auxiliary } = item.conjugations
      const allowed = []
      if (auxiliary === 'hebben' || auxiliary === 'hebben/zijn') allowed.push('ik heb ', 'heb ')
      if (auxiliary === 'zijn' || auxiliary === 'hebben/zijn') allowed.push('ik ben ', 'ben ')
      return allowed
    }
  }
}

export function checkVerbAnswer(input: string, card: VerbDrillCard): SpellingCheckResult {
  const targets = expandVerbTargets(card.expected)
    .map(original => ({ original, normalized: normalizeSpelling(original) }))
  const normalized = normalizeSpelling(input)
  const inputs = [normalized]
  const prefix = prefixes(card).find(value => normalized.startsWith(value))
  if (prefix) inputs.push(normalized.slice(prefix.length))

  for (const outcome of ['exact', 'accent'] as const) {
    const fold = outcome === 'exact' ? (value: string) => value : stripDiacritics
    for (const candidate of inputs) {
      const key = fold(candidate)
      const match = targets.find(target => fold(target.normalized) === key)
      if (match) {
        return { outcome, correct: true, matchedTarget: match.original, diff: diffSpelling(candidate, match.original) }
      }
    }
  }
  const matchedTarget = targets[0]?.original ?? card.expected.trim()
  return { outcome: 'wrong', correct: false, matchedTarget, diff: diffSpelling(inputs.at(-1)!, matchedTarget) }
}

export function sampleLocalVerbPractice(userId: number, limit = 15): VerbPracticeItem[] | null {
  const deckId = getCachedActiveDeckId(userId) ?? 0
  const tiers: VerbPracticeItem[][] = [[], [], [], []]
  for (const { word, sameDeck } of getCachedDistractorPool(userId, deckId)) {
    const c = word.conjugations
    if (!c?.present_sg?.trim() || !c.past_sg?.trim() || !c.past_pl?.trim() || !c.past_participle?.trim()) continue
    const progress = getCachedProgress(userId, word.id)
    const weak = progress?.status === 'learned' && progress.consecutive_lapses >= 2
    const tier = tiers[weak ? 0 : progress ? 1 : sameDeck ? 2 : 3]
    tier.push({
      word_id: word.id, lemma: word.lemma, syllables: word.syllables, is_reflexive: word.is_reflexive,
      en: word.senses.find(s => s.pos === 'verb' && s.en)?.en ?? word.senses[0]?.en ?? '',
      audio_word_url: word.audio_word_url, conjugations: c,
    })
  }
  const items = tiers.flatMap(tier => shuffle(tier, Math.random)).slice(0, limit)
  return items.length < Math.min(limit, 5) ? null : items
}
