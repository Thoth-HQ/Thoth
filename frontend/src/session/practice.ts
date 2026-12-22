import { recordPracticeAttempt } from '../api/client'
import type {
  ArticlePracticeItem, ClozeItem, PracticeAttemptInput, SpellingPracticeItem,
} from '../types/api'
import { normalizeSpelling, stripDiacritics } from './spelling'
import { primaryVerbTarget, type VerbDrillCard } from './verbDrill'

export type AttemptMeta = {
  correct: boolean
  hintUsed: boolean
  revealed: boolean
  errorCode?: string
  durationMs?: number
}

export function clampDurationMs(ms?: number): number | undefined {
  if (ms === undefined || !Number.isFinite(ms)) return undefined
  return Math.max(0, Math.min(600_000, Math.round(ms)))
}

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
    case 'missing_particle': return 'Missing particle'
    case 'wrong_auxiliary': return 'Wrong auxiliary'
    case 'wrong_article': return 'Wrong article'
    default: return null
  }
}

export function buildArticleAttempt(item: ArticlePracticeItem, attempt: AttemptMeta): PracticeAttemptInput {
  return {
    target_kind: 'word',
    target_key: `word:${item.lemma}`,
    word_id: item.word_id,
    skill: 'article',
    exercise_type: 'choice',
    prompt_hash: `article:${item.word_id}:${item.lemma}`,
    correct: attempt.correct,
    hint_used: attempt.hintUsed,
    error_code: attempt.correct ? undefined : (attempt.errorCode || 'wrong_article'),
    duration_ms: clampDurationMs(attempt.durationMs),
    sample_prompt: {
      lemma: item.lemma,
      article: item.article,
      en: item.en,
      syllables: item.syllables,
    },
  }
}

export function buildSpellingAttempt(item: SpellingPracticeItem, attempt: AttemptMeta): PracticeAttemptInput {
  return {
    target_kind: 'word',
    target_key: `word:${item.lemma}`,
    word_id: item.word_id,
    skill: 'spelling',
    exercise_type: 'typing',
    prompt_hash: `spelling:${item.word_id}:${item.lemma}`,
    correct: attempt.correct,
    hint_used: attempt.hintUsed,
    error_code: attempt.correct ? undefined : (attempt.errorCode || 'wrong_spelling'),
    duration_ms: clampDurationMs(attempt.durationMs),
    sample_prompt: {
      lemma: item.lemma,
      variants: item.variants,
      article: item.article,
      pos: item.pos,
      en: item.en,
      syllables: item.syllables,
    },
  }
}

export function buildVerbAttempt(card: VerbDrillCard, attempt: AttemptMeta): PracticeAttemptInput {
  return {
    target_kind: 'form',
    target_key: `form:${card.item.lemma}:${card.tense}`,
    word_id: card.item.word_id,
    skill: 'conjugation',
    exercise_type: 'typing',
    prompt_hash: `conjugation:${card.item.word_id}:${card.tense}`,
    correct: attempt.correct,
    hint_used: attempt.hintUsed,
    error_code: attempt.correct ? undefined : (attempt.errorCode || 'wrong_conjugation'),
    duration_ms: clampDurationMs(attempt.durationMs),
    sample_prompt: {
      tense: card.tense,
      label: card.label,
      cue: card.cue,
      expected: card.expected,
      is_reflexive: card.item.is_reflexive,
      syllables: card.item.syllables,
      conjugations: card.item.conjugations,
    },
  }
}

export function buildClozeAttempt(item: ClozeItem, attempt: AttemptMeta): PracticeAttemptInput {
  return {
    target_kind: item.target_kind,
    target_key: item.target_key,
    word_id: item.word_id ?? undefined,
    skill: 'cloze',
    exercise_type: 'cloze',
    prompt_hash: item.prompt_hash,
    correct: attempt.correct,
    hint_used: attempt.hintUsed,
    error_code: attempt.correct ? undefined : (attempt.errorCode || 'wrong_cloze'),
    duration_ms: clampDurationMs(attempt.durationMs),
    sample_prompt: {
      source_type: item.source_type,
      source_id: item.source_id,
      nl: item.nl,
      en: item.en,
      blanks: item.blanks,
      audio_url: item.audio_url,
      degraded_single_blank: item.degraded_single_blank,
    },
  }
}

export function reportPracticeAttempt(input: PracticeAttemptInput): void {
  void recordPracticeAttempt(input).catch(() => {
    // Attempt telemetry must not block drill progression.
  })
}
