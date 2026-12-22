import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { dismissMistake, getActiveMistakes, recordPracticeAttempt } from '../api/client'
import { audioPlayer } from '../audio/player'
import { DrillClozeForm } from '../components/DrillCloze'
import { DrillAudioButton, DrillPanel, type DrillCardProps } from '../components/DrillSession'
import { DrillTokenOrderForm } from '../components/DrillTokenOrder'
import { DrillTypingForm } from '../components/DrillTyping'
import { Icon } from '../components/Icons'
import { LoadState, useLoad } from '../components/LoadState'
import { primary, useShortcuts } from '../components/StudySession'
import { ArticlePill } from '../components/WordDetail'
import { getArticleHint } from '../session/articleRules'
import { buildAlternateClozeBlanks } from '../session/cloze'
import { findGrammarItem, type GrammarErrorCode, type GrammarPackId, type GrammarTokenOrderItem } from '../session/grammar'
import { clampDurationMs, classifyVerbError } from '../session/practice'
import { checkSpelling } from '../session/spelling'
import { createStudyTimer } from '../session/timer'
import {
  buildVerbCard, checkVerbAnswer, primaryVerbTarget,
  type VerbDrillCard, type VerbTense,
} from '../session/verbDrill'
import type {
  ClozeBlank, Conjugations, MistakeItem, MistakeState, PracticeExerciseType, PracticeSkill,
} from '../types/api'
import { VerbParadigm } from './VerbPracticePage'

type AttemptAnswer = {
  correct: boolean
  hintUsed: boolean
  revealed: boolean
  errorCode?: string
}

type AttemptStatus =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; state: MistakeState | '' }
  | { kind: 'error' }

function exerciseTypeForSkill(skill: PracticeSkill): PracticeExerciseType {
  switch (skill) {
    case 'article': return 'choice'
    case 'spelling':
    case 'conjugation':
    case 'listening': return 'typing'
    case 'cloze': return 'cloze'
    case 'word_order': return 'token_order'
  }
}

function defaultPromptHash(item: MistakeItem): string {
  const base = item.last_prompt_hash || `${item.target_key}:${item.skill}`
  const hash = item.state === 'clearing' ? `mistakes:verify:${base}` : base
  return hash.slice(0, 128)
}

function alternatePromptHash(item: MistakeItem): string {
  const alt = item.alternate_examples.find(ex => ex.prompt_hash && ex.prompt_hash !== item.last_prompt_hash)
  if (alt) return alt.prompt_hash.slice(0, 128)
  return defaultPromptHash(item)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function asBlanks(value: unknown): ClozeBlank[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const blanks: ClozeBlank[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return null
    const entry = raw as Record<string, unknown>
    if (
      typeof entry.start !== 'number' ||
      typeof entry.end !== 'number' ||
      typeof entry.answer !== 'string'
    ) {
      return null
    }
    blanks.push({
      start: entry.start,
      end: entry.end,
      answer: entry.answer,
      kind: typeof entry.kind === 'string' ? entry.kind : 'target',
    })
  }
  return blanks
}

function asConjugations(value: unknown): Conjugations | null {
  if (!value || typeof value !== 'object') return null
  const c = value as Record<string, unknown>
  if (
    typeof c.present_sg !== 'string' ||
    typeof c.past_sg !== 'string' ||
    typeof c.past_pl !== 'string' ||
    typeof c.past_participle !== 'string'
  ) {
    return null
  }
  const aux = c.auxiliary === 'zijn' || c.auxiliary === 'hebben/zijn' ? c.auxiliary : 'hebben'
  return {
    is_separable: Boolean(c.is_separable),
    auxiliary: aux,
    present_sg: c.present_sg,
    past_sg: c.past_sg,
    past_pl: c.past_pl,
    past_participle: c.past_participle,
  }
}

function asVerbTense(value: unknown): VerbTense {
  return value === 'present_sg' || value === 'past_sg' || value === 'past_pl' || value === 'past_participle'
    ? value
    : 'past_sg'
}

function asGrammarErrorCode(value: unknown): GrammarErrorCode {
  return value === 'subordinate_order' || value === 'separable_order' ? value : 'v2_order'
}

function resolveGrammarMistake(item: MistakeItem): { grammarItem: GrammarTokenOrderItem; promptHash: string } | null {
  const catalogMatch = findGrammarItem(item.target_key, item.last_prompt_hash)
  if (catalogMatch && catalogMatch.id !== item.last_prompt_hash) {
    return { grammarItem: catalogMatch, promptHash: catalogMatch.id.slice(0, 128) }
  }
  const sample = item.sample_prompt ?? {}
  const tokens = asStringArray(sample.tokens)
  const en = asString(sample.en)
  const ruleHint = asString(sample.rule_hint)
  if (tokens.length > 0 && en && ruleHint) {
    const rawAccepted = Array.isArray(sample.accepted)
      ? sample.accepted.map(entry => asStringArray(entry)).filter(entry => entry.length === tokens.length)
      : []
    const packId: GrammarPackId = sample.pack_id === 'separable' ? 'separable' : 'v2'
    return {
      grammarItem: {
        id: asString(sample.id) ?? item.last_prompt_hash ?? item.target_key,
        pack_id: packId,
        target_key: item.target_key,
        rule_label: asString(sample.rule_label) ?? 'Word order',
        en,
        starts_with: asString(sample.starts_with),
        tokens,
        accepted: rawAccepted,
        punctuation: typeof sample.punctuation === 'string' ? sample.punctuation : '.',
        rule_hint: ruleHint,
        error_code: asGrammarErrorCode(sample.error_code ?? item.last_error_code),
      },
      promptHash: defaultPromptHash(item),
    }
  }
  if (catalogMatch) {
    return { grammarItem: catalogMatch, promptHash: defaultPromptHash(item) }
  }
  return null
}

export function MistakesPage() {
  const [round, setRound] = useState(0)
  return <MistakesLoader key={round} onRestart={() => setRound(r => r + 1)} />
}

function MistakesLoader({ onRestart }: { onRestart: () => void }) {
  const load = useCallback(() => getActiveMistakes(10), [])
  const { data, failed, retry } = useLoad(load)
  if (!data) {
    return (
      <section className="my-auto flex flex-col items-center gap-3">
        <LoadState failed={failed} retry={retry} />
        <Link to="/practice" className="inline-flex items-center text-sm font-medium text-[var(--ink-muted)] underline">
          Back to Practice
        </Link>
      </section>
    )
  }
  return <MistakesRound initialItems={data.items} initialTotal={data.total} onRestart={onRestart} />
}

function MistakeStateBadge({ status }: { status: AttemptStatus }) {
  if (status.kind === 'saved' && status.state === 'resolved') {
    return (
      <span className="rounded-pill bg-[var(--surface-teal-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--accent-teal-ink)]">
        Resolved
      </span>
    )
  }
  if (status.kind === 'saved' && status.state === 'clearing') {
    return (
      <span className="rounded-pill bg-[var(--surface-het)] px-2 py-0.5 text-xs font-semibold text-[var(--accent-amber)]">
        Cleared once
      </span>
    )
  }
  return null
}

function MistakesRound({ initialItems, initialTotal, onRestart }: {
  initialItems: MistakeItem[]
  initialTotal: number
  onRestart: () => void
}) {
  const [items, setItems] = useState(initialItems)
  const [total, setTotal] = useState(initialTotal)
  const [index, setIndex] = useState(0)
  const [inFeedback, setInFeedback] = useState(false)
  const [status, setStatus] = useState<AttemptStatus>({ kind: 'idle' })
  const [dismissBusy, setDismissBusy] = useState(false)
  const [dismissError, setDismissError] = useState(false)
  const [resolvedCount, setResolvedCount] = useState(0)
  const [dismissedCount, setDismissedCount] = useState(0)
  const [answeredCount, setAnsweredCount] = useState(0)
  const timerRef = useRef<ReturnType<typeof createStudyTimer> | null>(null)
  const itemStartMs = useRef(0)
  const activeIdRef = useRef(0)

  useEffect(() => {
    const timer = createStudyTimer()
    timerRef.current = timer
    return () => {
      timer.dispose()
      timerRef.current = null
    }
  }, [])

  const finished = items.length > 0 && index >= items.length
  const current = !finished && items.length > 0 ? items[index] : undefined

  const resolvedCloze = useMemo(() => {
    if (!current || current.skill !== 'cloze') return null
    for (const alt of current.alternate_examples) {
      if (!alt.prompt_hash || alt.prompt_hash === current.last_prompt_hash) continue
      const blanks = buildAlternateClozeBlanks(alt.nl, alt.target_forms, current.lemma)
      if (blanks) {
        return { nl: alt.nl, en: alt.en, blanks, audioUrl: alt.audio_url, promptHash: alt.prompt_hash.slice(0, 128) }
      }
    }
    const sample = current.sample_prompt ?? {}
    const nl = asString(sample.nl)
    const blanks = asBlanks(sample.blanks)
    if (nl && blanks) {
      return {
        nl,
        en: asString(sample.en) ?? current.en,
        blanks,
        audioUrl: asString(sample.audio_url) ?? null,
        promptHash: defaultPromptHash(current),
      }
    }
    return null
  }, [current])

  const resolvedGrammar = useMemo(() => {
    if (!current || current.skill !== 'word_order') return null
    return resolveGrammarMistake(current)
  }, [current])

  const audioUrl = current
    ? (current.skill === 'cloze' ? (resolvedCloze?.audioUrl ?? current.audio_word_url) : current.audio_word_url)
    : null

  useEffect(() => {
    return audioPlayer.stop
  }, [current?.target_id, current?.skill])

  function replay() {
    if (audioUrl) void audioPlayer.play(audioUrl)
  }

  function advance() {
    if (!inFeedback) return
    activeIdRef.current++
    itemStartMs.current = timerRef.current?.readMs() ?? 0
    setInFeedback(false)
    setStatus({ kind: 'idle' })
    setDismissError(false)
    setIndex(i => i + 1)
  }

  async function submitAttempt(answer: AttemptAnswer, promptHash: string) {
    if (!current || inFeedback) return
    audioPlayer.unlock()
    const token = ++activeIdRef.current
    const elapsed = timerRef.current?.readMs() ?? 0
    const durationMs = clampDurationMs(elapsed - itemStartMs.current)
    itemStartMs.current = elapsed
    setInFeedback(true)
    setAnsweredCount(c => c + 1)
    setDismissError(false)
    setStatus({ kind: 'saving' })

    try {
      const saved = await recordPracticeAttempt({
        target_kind: current.target_kind,
        target_key: current.target_key,
        word_id: current.word_id ?? undefined,
        skill: current.skill,
        exercise_type: exerciseTypeForSkill(current.skill),
        prompt_hash: promptHash,
        correct: answer.correct,
        hint_used: answer.hintUsed,
        error_code: answer.correct ? undefined : (answer.errorCode || `wrong_${current.skill}`),
        duration_ms: durationMs,
      })
      if (activeIdRef.current !== token) return
      setStatus({ kind: 'saved', state: saved.mistake_state })
      if (saved.mistake_state === 'resolved') {
        setResolvedCount(c => c + 1)
        setTotal(t => Math.max(0, t - 1))
      }
    } catch {
      if (activeIdRef.current !== token) return
      setStatus({ kind: 'error' })
    }
  }

  async function handleDismiss() {
    if (!current || dismissBusy) return
    const target = current
    setDismissBusy(true)
    setDismissError(false)
    try {
      await dismissMistake(target.target_id, target.skill)
      activeIdRef.current++
      setDismissedCount(c => c + 1)
      setTotal(t => Math.max(0, t - 1))
      setInFeedback(false)
      setStatus({ kind: 'idle' })
      itemStartMs.current = timerRef.current?.readMs() ?? 0
      setItems(prev => prev.filter((_, i) => i !== index))
    } catch {
      setDismissError(true)
    } finally {
      setDismissBusy(false)
    }
  }

  useShortcuts(finished || !inFeedback || !current, { ' ': advance, enter: advance, r: replay })

  const back = (
    <Link to="/practice" aria-label="Back to Practice" className="grid min-h-[44px] min-w-[44px] place-items-center">
      <Icon name="back" size={22} />
    </Link>
  )

  if (!items.length) {
    return (
      <section className="my-auto flex flex-col items-center gap-3 text-center">
        <h1 className="text-xl font-semibold">
          {dismissedCount > 0 ? 'Mistakes cleared' : 'No active mistakes'}
        </h1>
        <Link to="/practice" className="text-sm font-medium text-[var(--ink-muted)] underline">Back to Practice</Link>
      </section>
    )
  }

  if (finished) {
    return (
      <>
        <header className="flex shrink-0 items-center justify-between gap-2 py-2">
          {back}
          <span className="text-sm font-semibold">Mistakes</span>
          <span className="min-w-[44px]" aria-hidden="true" />
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-2">
          <section className="paper-card rounded-md p-6 text-center">
            <h1 className="text-3xl font-bold tabular-nums">{resolvedCount} resolved</h1>
            <div className="mt-2 flex items-center justify-center gap-4 text-sm text-[var(--ink-muted)] tabular-nums">
              <span>{answeredCount} practiced</span>
              <span>{total} remaining</span>
            </div>
          </section>
        </div>
        <footer className="flex shrink-0 flex-col gap-2 py-2">
          {total > 0 && (
            <button type="button" className={primary + ' w-full'} onClick={onRestart}>
              Practice again
            </button>
          )}
          <Link to="/practice" className={total > 0
            ? 'inline-flex min-h-[44px] items-center justify-center text-sm font-medium text-[var(--ink-muted)] underline'
            : primary + ' inline-flex w-full items-center justify-center'}>
            Back to Practice
          </Link>
        </footer>
      </>
    )
  }

  const item = current!
  const cardKey = `${item.target_id}:${item.skill}`
  const isResolved = status.kind === 'saved' && status.state === 'resolved'
  const dismissButton = !isResolved ? (
    <button type="button" disabled={dismissBusy} onClick={() => void handleDismiss()}
      className="inline-flex min-h-[44px] items-center px-2 text-sm font-medium text-[var(--ink-muted)] disabled:opacity-50">
      Dismiss
    </button>
  ) : null

  const extraFeedback = (
    <>
      <MistakeStateBadge status={status} />
      {inFeedback && status.kind === 'error' && (
        <span role="alert" className="text-sm text-[var(--accent-danger)]">Could not save attempt</span>
      )}
    </>
  )

  const promptHash = item.skill === 'cloze' && resolvedCloze
    ? resolvedCloze.promptHash
    : item.skill === 'word_order' && resolvedGrammar
      ? resolvedGrammar.promptHash
      : alternatePromptHash(item)

  const mockSession = {
    item,
    index,
    inFeedback,
    syllableBreaks: true,
    answer: (answer: AttemptAnswer) => void submitAttempt(answer, promptHash),
    replay,
    starButton: null,
    starError: null,
  }

  return (
    <>
      <header className="flex shrink-0 items-center justify-between gap-2 py-2">
        {back}
        <span className="text-sm font-semibold tabular-nums">{index + 1} / {items.length}</span>
        <span className="min-w-[44px] text-right text-sm font-medium text-[var(--accent-terracotta)] tabular-nums">
          {total}
        </span>
      </header>
      <div className="h-1.5 w-full shrink-0 overflow-hidden rounded-pill bg-black/8">
        <span className="block h-full origin-left bg-[var(--accent-terracotta)] transition-transform"
          style={{ transform: `scaleX(${(index + Number(inFeedback)) / items.length})` }} />
      </div>
      {dismissError && (
        <p role="alert" className="shrink-0 text-center text-sm text-[var(--accent-danger)]">
          Could not dismiss mistake. Try again.
        </p>
      )}
      <MistakeCardBody key={cardKey} item={item} session={mockSession} inFeedback={inFeedback}
        resolvedCloze={resolvedCloze} resolvedGrammar={resolvedGrammar} extraFeedback={extraFeedback}
        secondaryAction={dismissButton} onAnswer={answer => void submitAttempt(answer, promptHash)} />
      {inFeedback && (
        <footer className="flex shrink-0 items-center gap-2 py-2">
          {dismissButton && (
            <button type="button" disabled={dismissBusy} onClick={() => void handleDismiss()}
              className="frost frost-strong min-h-14 rounded-md px-4 text-sm font-semibold text-[var(--ink-muted)] disabled:opacity-50">
              Dismiss
            </button>
          )}
          <button type="button" className={primary + ' flex-1'} onClick={advance}>
            {index + 1 === items.length ? 'Finish' : 'Next'}
          </button>
        </footer>
      )}
    </>
  )
}

function MistakeCardBody({ item, session, inFeedback, resolvedCloze, resolvedGrammar, extraFeedback, secondaryAction, onAnswer }: {
  item: MistakeItem
  session: DrillCardProps<MistakeItem>
  inFeedback: boolean
  resolvedCloze: { nl: string; en: string; blanks: ClozeBlank[]; audioUrl: string | null; promptHash: string } | null
  resolvedGrammar: { grammarItem: GrammarTokenOrderItem; promptHash: string } | null
  extraFeedback: ReactNode
  secondaryAction: ReactNode
  onAnswer: (answer: AttemptAnswer) => void
}) {
  const sample = item.sample_prompt ?? {}
  if (item.skill === 'word_order' && resolvedGrammar) {
    return (
      <DrillTokenOrderForm
        item={resolvedGrammar.grammarItem}
        extraFeedback={extraFeedback}
        secondaryAction={secondaryAction}
        onSubmit={onAnswer}
      />
    )
  }
  if (item.skill === 'cloze' && resolvedCloze) {
    return (
      <DrillClozeForm
        nl={resolvedCloze.nl}
        en={resolvedCloze.en}
        blanks={resolvedCloze.blanks}
        audioUrl={resolvedCloze.audioUrl ?? item.audio_word_url}
        lemma={item.lemma}
        article={item.article}
        index={session.index}
        replay={session.replay}
        extraFeedback={extraFeedback}
        secondaryAction={secondaryAction}
        onSubmit={onAnswer}
      />
    )
  }

  if (item.skill === 'article') {
    const rawArticle = asString(sample.article) ?? item.article
    if (rawArticle === 'de' || rawArticle === 'het') {
      const syllables = asString(sample.syllables) ?? null
      const en = asString(sample.en) ?? item.en
      return (
        <ArticleMistakeCard
          lemma={item.lemma}
          syllables={syllables}
          article={rawArticle}
          en={en}
          audioUrl={item.audio_word_url}
          inFeedback={inFeedback}
          replay={session.replay}
          extraFeedback={extraFeedback}
          secondaryAction={secondaryAction}
          onAnswer={onAnswer}
        />
      )
    }
  }

  if (item.skill === 'spelling') {
    const syllables = asString(sample.syllables) ?? null
    const article = asString(sample.article) ?? item.article
    const pos = asString(sample.pos) ?? ''
    const en = asString(sample.en) ?? item.en
    const variants = asStringArray(sample.variants)
    return (
      <DrillTypingForm
        session={session}
        word={{ lemma: item.lemma, audio_word_url: item.audio_word_url }}
        target={item.lemma}
        inputLabel="Spell the Dutch word"
        placeholder="Type Dutch word"
        expectedLabel="Spelling"
        errorCode="wrong_spelling"
        check={input => checkSpelling(input, { lemma: item.lemma, variants, article })}
        gloss={en}
        extraFeedback={extraFeedback}
        secondaryAction={secondaryAction}
        heading={
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 lang="nl" className="min-w-0 text-3xl font-bold wrap-anywhere sm:text-4xl">{syllables ?? item.lemma}</h1>
            {article && <ArticlePill article={article} />}
          </div>
        }
      >
        {item.audio_word_url && (
          <div className="mb-3 flex flex-col items-center gap-1">
            <DrillAudioButton url={item.audio_word_url} lemma={item.lemma} replay={session.replay} />
          </div>
        )}
        {pos && <p className="text-sm font-medium text-[var(--ink-muted)]">{pos}</p>}
        <p lang="en" className={(pos ? 'mt-1 ' : '') + 'text-xl font-semibold wrap-anywhere'}>{en}</p>
      </DrillTypingForm>
    )
  }

  if (item.skill === 'conjugation') {
    const conjugations = asConjugations(sample.conjugations)
    if (conjugations && item.word_id !== null) {
      const tense = asVerbTense(sample.tense)
      const card: VerbDrillCard = buildVerbCard({
        word_id: item.word_id,
        lemma: item.lemma,
        syllables: asString(sample.syllables) ?? null,
        is_reflexive: Boolean(sample.is_reflexive),
        en: item.en,
        audio_word_url: item.audio_word_url,
        conjugations,
      }, tense)
      const altGloss = item.alternate_examples.find(ex => ex.en)?.en
      return (
        <DrillTypingForm
          session={session}
          word={{ lemma: item.lemma, audio_word_url: item.audio_word_url }}
          target={primaryVerbTarget(card.expected)}
          inputLabel={'Conjugate ' + item.lemma}
          placeholder="Type verb form"
          expectedLabel="Form"
          errorCode="wrong_conjugation"
          classifyError={(input, _it, revealed) => classifyVerbError(input, card, revealed)}
          check={input => checkVerbAnswer(input, card)}
          paradigm={correct => <VerbParadigm card={card} correct={correct} />}
          extraFeedback={extraFeedback}
          secondaryAction={secondaryAction}
          heading={
            <>
              <h1 lang="nl" className="text-2xl font-bold wrap-anywhere sm:text-3xl">{card.item.syllables ?? card.item.lemma}</h1>
              <p className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-[var(--ink-muted)]">
                <span>{conjugations.is_separable ? 'Separable verb' : 'Verb'}</span>
                <strong lang="nl" className="font-semibold text-[var(--ink)]">{conjugations.auxiliary}</strong>
              </p>
            </>
          }
        >
          <h1 lang="nl" className="text-3xl font-bold wrap-anywhere sm:text-4xl">{item.lemma}</h1>
          <p lang="en" className="mt-2 text-base text-[var(--ink-muted)] wrap-anywhere">{altGloss ?? item.en}</p>
          {item.audio_word_url && (
            <div className="mt-3 flex flex-col items-center gap-1">
              <DrillAudioButton url={item.audio_word_url} lemma={item.lemma} replay={session.replay} />
            </div>
          )}
          <div className="mt-4 border-t border-black/10 pt-4">
            <p className="text-sm font-semibold text-[var(--accent-terracotta)]">{card.label}</p>
            <p lang="nl" className="mt-1 text-xl font-semibold text-[var(--ink)]">
              {card.cue} <span className="text-[var(--ink-soft)]">___</span>
            </p>
          </div>
        </DrillTypingForm>
      )
    }
  }

  return (
    <SelfCheckMistakeCard
      item={item}
      inFeedback={inFeedback}
      replay={session.replay}
      extraFeedback={extraFeedback}
      secondaryAction={secondaryAction}
      onAnswer={onAnswer}
    />
  )
}

function ArticleMistakeCard({ lemma, syllables, article, en, audioUrl, inFeedback, replay, extraFeedback, secondaryAction, onAnswer }: {
  lemma: string
  syllables: string | null
  article: 'de' | 'het'
  en: string
  audioUrl: string | null
  inFeedback: boolean
  replay: () => void
  extraFeedback: ReactNode
  secondaryAction: ReactNode
  onAnswer: (answer: AttemptAnswer) => void
}) {
  const [picked, setPicked] = useState<'de' | 'het' | null>(null)
  const hint = inFeedback && picked !== article ? getArticleHint(lemma, article) : null

  function pick(choice: 'de' | 'het') {
    if (inFeedback) return
    setPicked(choice)
    const correct = choice === article
    onAnswer({
      correct,
      hintUsed: false,
      revealed: false,
      errorCode: correct ? undefined : 'wrong_article',
    })
  }

  useShortcuts(inFeedback, {
    d: () => pick('de'), '1': () => pick('de'),
    h: () => pick('het'), '2': () => pick('het'), r: replay,
  })

  return (
    <DrillPanel actions={!inFeedback && (
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-2 gap-3">
          <button type="button" onClick={() => pick('de')}
            className="frost frost-strong flex min-h-16 items-center justify-center rounded-md bg-[var(--surface-de)] text-xl font-bold text-[var(--accent-noun)]">
            de
          </button>
          <button type="button" onClick={() => pick('het')}
            className="frost frost-strong flex min-h-16 items-center justify-center rounded-md bg-[var(--surface-het)] text-xl font-bold text-[var(--accent-amber)]">
            het
          </button>
        </div>
        {secondaryAction && <div className="flex justify-center">{secondaryAction}</div>}
      </div>
    )}>
      <div className="frost frost-strong rounded-lg p-6 text-center">
        <h1 lang="nl" className="text-3xl font-bold wrap-anywhere sm:text-4xl">{syllables ?? lemma}</h1>
        {en && <p lang="en" className="mt-2 text-lg text-[var(--ink-muted)] wrap-anywhere">{en}</p>}
        {audioUrl && (
          <div className="mt-4 flex flex-col items-center gap-1">
            <DrillAudioButton url={audioUrl} lemma={lemma} replay={replay} />
          </div>
        )}
      </div>
      {inFeedback && (
        <div className="frost frost-strong flex flex-col gap-2 rounded-md p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className={'text-sm font-semibold ' +
              (picked === article ? 'text-[var(--accent-teal-ink)]' : 'text-[var(--accent-danger)]')}>
              {picked === article ? 'Correct' : 'Missed'}
            </span>
            {extraFeedback}
          </div>
          <div className="flex items-center gap-2">
            <ArticlePill article={article} />
            <strong lang="nl" className="text-base font-semibold wrap-anywhere">{lemma}</strong>
          </div>
          {picked !== article && (
            <p className="text-sm font-semibold text-[var(--accent-terracotta)]">Wrong article</p>
          )}
          {hint && <p className="text-sm text-[var(--ink-muted)]">{hint}</p>}
        </div>
      )}
    </DrillPanel>
  )
}

function SelfCheckMistakeCard({ item, inFeedback, replay, extraFeedback, secondaryAction, onAnswer }: {
  item: MistakeItem
  inFeedback: boolean
  replay: () => void
  extraFeedback: ReactNode
  secondaryAction: ReactNode
  onAnswer: (answer: AttemptAnswer) => void
}) {
  const [revealed, setRevealed] = useState(false)
  const [correct, setCorrect] = useState<boolean | null>(null)
  const example = item.alternate_examples[0]?.nl ?? asString(item.sample_prompt?.nl)

  return (
    <DrillPanel actions={!inFeedback && (
      revealed ? (
        <div className="grid grid-cols-2 gap-3">
          <button type="button" onClick={() => { setCorrect(false); onAnswer({ correct: false, hintUsed: false, revealed: true }) }}
            className="frost frost-strong min-h-14 rounded-md font-semibold text-[var(--accent-danger)]">
            Still missed
          </button>
          <button type="button" onClick={() => { setCorrect(true); onAnswer({ correct: true, hintUsed: false, revealed: true }) }}
            className={primary}>
            Got it
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <button type="button" onClick={() => setRevealed(true)} className={primary + ' w-full'}>
            Show answer
          </button>
          {secondaryAction && <div className="flex justify-center">{secondaryAction}</div>}
        </div>
      )
    )}>
      <div className="frost frost-strong flex flex-col gap-3 rounded-lg p-6 text-center">
        <div className="flex flex-wrap items-center justify-center gap-2">
          <h1 lang="nl" className="text-3xl font-bold wrap-anywhere sm:text-4xl">{item.lemma || item.skill}</h1>
          {revealed && item.article && <ArticlePill article={item.article} />}
        </div>
        {example && <p lang="nl" className="text-base text-[var(--ink-muted)] wrap-anywhere">{example}</p>}
        {revealed && item.en && <p lang="en" className="text-lg font-medium text-[var(--ink)] wrap-anywhere">{item.en}</p>}
        {item.audio_word_url && (
          <div className="mt-1 flex flex-col items-center gap-1">
            <DrillAudioButton url={item.audio_word_url} lemma={item.lemma} replay={replay} />
          </div>
        )}
        {inFeedback && (
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2 border-t border-black/10 pt-3">
            <span className={'text-sm font-semibold ' +
              (correct ? 'text-[var(--accent-teal-ink)]' : 'text-[var(--accent-danger)]')}>
              {correct ? 'Correct' : 'Missed'}
            </span>
            {extraFeedback}
          </div>
        )}
      </div>
    </DrillPanel>
  )
}
