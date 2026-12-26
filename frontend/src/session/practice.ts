import { translate } from '../i18n/messages'
import { normalizeSpelling, stripDiacritics } from './spelling'
import { primaryVerbTarget, type VerbDrillCard } from './verbDrill'

export function classifyVerbError(input: string, card: VerbDrillCard, revealed: boolean): string {
  if (revealed) return 'wrong_conjugation'
  const normalized = normalizeSpelling(input)
  if (!normalized) return 'wrong_conjugation'

  if (card.tense === 'past_participle') {
    const aux = card.item.conjugations.auxiliary
    if (aux === 'zijn' && /^(?:ik\s+)?heb\b/.test(normalized)) return 'wrong_auxiliary'
    if (aux === 'hebben' && /^(?:ik\s+)?ben\b/.test(normalized)) return 'wrong_auxiliary'
  }

  if (card.item.conjugations.is_separable && card.tense !== 'past_participle') {
    const parts = primaryVerbTarget(card.expected).split(/\s+/).filter(Boolean)
    if (parts.length === 2) {
      const stem = normalizeSpelling(parts[0])
      const stripped = normalized.replace(/^(?:ik|hij|zij|wij|we)\s+/, '')
      if (stripped === stem || stripDiacritics(stripped) === stripDiacritics(stem)) {
        return 'missing_particle'
      }
    }
  }

  return 'wrong_conjugation'
}

export function formatErrorDiagnostic(errorCode?: string): string | null {
  switch (errorCode) {
    case 'missing_particle': return translate('Missing particle')
    case 'wrong_auxiliary': return translate('Wrong auxiliary')
    case 'v2_order': return translate('Verb stays in second position')
    case 'subordinate_order': return translate('Verb moves to the end')
    case 'separable_order': return translate('Check separable verb placement')
    default: return null
  }
}
