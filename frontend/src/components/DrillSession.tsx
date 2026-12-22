import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { finishPracticeSession, newIdempotencyKey, updateWordFlags } from '../api/client'
import { audioPlayer } from '../audio/player'
import { invalidateStudyCache, recordStudyMutation, warmAudio } from '../session/cache'
import { getCachedProgress } from '../session/packStore'
import { usePreferences } from '../session/preferences'
import { createStudyTimer } from '../session/timer'
import { AudioStatus } from './AudioStatus'
import { Icon } from './Icons'
import { LoadState, useLoad } from './LoadState'
import { primary, useShortcuts } from './StudySession'
import { ArticlePill } from './WordDetail'

export type DrillExerciseType = 'choice' | 'typing' | 'cloze' | 'token_order'

export interface DrillAttempt<TItem = unknown> {
  item: TItem
  wordId: number | null
  exerciseType: DrillExerciseType
  correct: boolean
  hintUsed: boolean
  revealed: boolean
  errorCode?: string
  durationMs?: number
}

type Answer = Pick<DrillAttempt, 'correct' | 'hintUsed' | 'revealed' | 'errorCode'>

export interface DrillCardProps<T> {
  item: T
  index: number
  inFeedback: boolean
  syllableBreaks: boolean
  answer: (result: Answer, mode?: 'advance' | 'feedback') => void
  replay: () => void
  starButton: ReactNode
  starError: ReactNode
}

interface DrillSessionProps<T> {
  userId: number
  title: string
  emptyTitle: string
  missedHeading: string
  saveErrorText?: string
  continueLabel?: string
  backTo?: string
  backLabel?: string
  skipSprintFinish?: boolean
  countdownMs?: number
  exerciseType: DrillExerciseType
  sampleLocal: (userId: number) => T[] | null
  fetchRemote: () => Promise<T[]>
  getWordId: (item: T) => number | null
  getItemKey?: (item: T) => string | number
  getLemma: (item: T) => string
  getAudioUrl: (item: T) => string | null
  Card: ComponentType<DrillCardProps<T>>
  renderMissedContent: (item: T) => ReactNode
  emptyAction?: ReactNode
  onAttempt?: (attempt: DrillAttempt<T>) => void
}

export function DrillSession<T>(props: DrillSessionProps<T>) {
  return <DrillRounds key={props.userId} {...props} />
}

type RoundProps<T> = DrillSessionProps<T> & { restart: (missed?: T[]) => void }

function DrillRounds<T>(props: DrillSessionProps<T>) {
  const [round, setRound] = useState(() => ({ key: 0, items: props.sampleLocal(props.userId) }))
  function restart(missed?: T[]) {
    setRound({ key: round.key + 1, items: missed ?? props.sampleLocal(props.userId) })
  }

  return round.items === null
    ? <RemoteRound key={round.key} {...props} restart={restart} />
    : <DrillRound key={round.key} {...props} restart={restart} items={round.items} />
}

function RemoteRound<T>(props: RoundProps<T>) {
  // Keep the loader fixed for this round even when the page re-renders.
  const [fetchRemote] = useState(() => props.fetchRemote)
  const { data, failed, retry } = useLoad(fetchRemote)
  if (data) return <DrillRound {...props} items={data} />
  return (
    <section className="my-auto flex flex-col items-center gap-3">
      <LoadState failed={failed} retry={retry} />
      <Link to={props.backTo ?? '/practice'} className="inline-flex items-center text-sm font-medium text-[var(--ink-muted)] underline">
        {props.backLabel ?? 'Back to Practice'}
      </Link>
    </section>
  )
}

function useSessionFinish(finished: boolean, answered: number, correct: number) {
  const timerRef = useRef<ReturnType<typeof createStudyTimer> | null>(null)
  const finishPendingRef = useRef<{ key: string; durationMs: number } | null>(null)
  const finishSentRef = useRef(false)
  const finishInFlightRef = useRef(false)
  const [finishError, setFinishError] = useState(false)

  useEffect(() => {
    const timer = createStudyTimer()
    timerRef.current = timer
    return () => {
      timer.dispose()
      timerRef.current = null
    }
  }, [])

  const sendFinish = useCallback(async () => {
    if (!answered || finishSentRef.current || finishInFlightRef.current) return
    finishInFlightRef.current = true
    finishPendingRef.current ??= {
      key: newIdempotencyKey(),
      durationMs: timerRef.current?.readMs() ?? 0,
    }
    const { key, durationMs } = finishPendingRef.current
    setFinishError(false)
    try {
      await finishPracticeSession({ total: answered, correct, duration_ms: durationMs }, key)
      finishSentRef.current = true
      invalidateStudyCache()
    } catch {
      setFinishError(true)
    } finally {
      finishInFlightRef.current = false
    }
  }, [answered, correct])

  useEffect(() => {
    if (finished && answered > 0) void sendFinish()
  }, [finished, answered, sendFinish])

  return { timerRef, finishError, sendFinish }
}

function useStars<T>({ userId, items, getWordId, getLemma }:
  Pick<DrillSessionProps<T>, 'userId' | 'getWordId' | 'getLemma'> & { items: T[] }) {
  const [starredIds, setStarredIds] = useState<Record<number, boolean>>(() => {
    const entries: [number, boolean][] = []
    for (const item of items) {
      const id = getWordId(item)
      if (id !== null) entries.push([id, !!getCachedProgress(userId, id)?.is_favorite])
    }
    return Object.fromEntries(entries)
  })
  const [savingStarId, setSavingStarId] = useState<number | null>(null)
  const [starError, setStarError] = useState(false)

  async function toggleStar(wordId: number) {
    if (savingStarId !== null) return
    setSavingStarId(wordId)
    setStarError(false)
    try {
      const saved = await updateWordFlags(wordId, { is_favorite: !starredIds[wordId] })
      recordStudyMutation({
        word_id: saved.word_id ?? wordId,
        status: saved.status,
        is_favorite: saved.is_favorite,
        sync_seq: saved.sync_seq,
      })
      setStarredIds(prev => ({ ...prev, [wordId]: saved.is_favorite }))
    } catch {
      setStarError(true)
    } finally {
      setSavingStarId(null)
    }
  }

  function starButton(item: T) {
    const id = getWordId(item)
    if (id === null) return null
    const starred = starredIds[id]
    return (
      <button type="button" aria-label={(starred ? 'Unstar ' : 'Star ') + getLemma(item)}
        aria-pressed={starred} disabled={savingStarId === id} onClick={() => void toggleStar(id)}
        className={'grid min-h-[44px] min-w-[44px] place-items-center disabled:opacity-50 ' +
          (starred ? 'text-[var(--accent-amber)] [&_svg]:fill-[var(--accent-amber-bar)]' : 'text-[var(--ink-soft)]')}>
        <Icon name="star" size={20} />
      </button>
    )
  }

  return {
    starButton,
    clearStarError: () => setStarError(false),
    starError: starError && <p role="alert" className="text-sm text-[var(--accent-danger)]">Could not update favorite. Try again.</p>,
  }
}

function DrillRound<T>(props: RoundProps<T> & { items: T[] }) {
  const { items, title, countdownMs, emptyTitle, emptyAction, saveErrorText = 'Could not save session.', missedHeading,
    backTo = '/practice', backLabel = 'Back to Practice', skipSprintFinish = false,
    exerciseType, Card, restart, getWordId, getItemKey, getLemma, getAudioUrl, renderMissedContent, onAttempt } = props
  const { autoPlay, syllableBreaks } = usePreferences()
  const [index, setIndex] = useState(0)
  const [remainingMs, setRemainingMs] = useState(countdownMs ?? 0)
  const [inFeedback, setInFeedback] = useState(false)
  const [correct, setCorrect] = useState(0)
  const [streak, setStreak] = useState(0)
  const [bestStreak, setBestStreak] = useState(0)
  const [missed, setMissed] = useState<T[]>([])
  const itemStartMs = useRef(0)
  const keyOf = (item: T) => (getItemKey ? getItemKey(item) : getWordId(item))
  const answered = index + Number(inFeedback)
  const timed = countdownMs !== undefined
  const finished = index >= items.length || (timed && remainingMs <= 0)
  const current = items[index]
  const url = finished ? null : getAudioUrl(current)
  const { timerRef, finishError, sendFinish } = useSessionFinish(finished && !skipSprintFinish, answered, correct)
  const { starButton, starError, clearStarError } = useStars(props)

  useEffect(() => {
    if (!timed || finished || inFeedback) return
    const interval = window.setInterval(() => {
      if (!document.hidden) setRemainingMs(ms => Math.max(0, ms - 100))
    }, 100)
    return () => window.clearInterval(interval)
  }, [timed, finished, inFeedback])

  useEffect(() => {
    if (!finished) warmAudio(items.slice(index, index + 4).map(getAudioUrl))
  }, [items, index, finished, getAudioUrl])

  useEffect(() => {
    if (url && autoPlay === 'all' && !inFeedback) void audioPlayer.play(url)
    return audioPlayer.stop
  }, [index, url, autoPlay, inFeedback])

  function replay() {
    if (url) void audioPlayer.play(url)
  }

  function advance() {
    if (onAttempt && inFeedback && index + 1 < items.length) itemStartMs.current = timerRef.current?.readMs() ?? 0
    clearStarError()
    setInFeedback(false)
    setIndex(index + 1)
  }

  function answer(result: Answer, mode: 'advance' | 'feedback' = 'feedback') {
    if (finished || inFeedback) return
    audioPlayer.unlock()
    const wordId = getWordId(current)
    if (onAttempt) {
      const elapsed = timerRef.current?.readMs() ?? 0
      const durationMs = Math.max(0, elapsed - itemStartMs.current)
      itemStartMs.current = elapsed
      onAttempt({ item: current, wordId, exerciseType, ...result, durationMs })
    }
    if (result.correct) {
      setCorrect(correct + 1)
      setStreak(streak + 1)
      setBestStreak(Math.max(bestStreak, streak + 1))
    } else {
      setStreak(0)
      const itemKey = keyOf(current)
      if (itemKey === null ? !missed.includes(current) : !missed.some(item => keyOf(item) === itemKey)) {
        setMissed([...missed, current])
      }
    }
    if (mode === 'advance') advance()
    else setInFeedback(true)
  }

  useShortcuts(finished || !inFeedback, { ' ': advance, enter: advance, r: replay })

  if (!items.length) {
    return (
      <section className="my-auto flex flex-col items-center gap-3">
        <h1 className="text-xl font-semibold">{emptyTitle}</h1>
        {emptyAction}
        <Link to={backTo} className="text-sm font-medium text-[var(--ink-muted)] underline">{backLabel}</Link>
      </section>
    )
  }

  const back = (
    <Link to={backTo} aria-label={backLabel} className="grid min-h-[44px] min-w-[44px] place-items-center">
      <Icon name="back" size={22} />
    </Link>
  )
  if (finished) {
    const accuracy = answered ? Math.round((correct / answered) * 100) : 0
    return (
      <>
        <header className="flex shrink-0 items-center justify-between gap-2 py-2">
          {back}
          <span className="text-sm font-semibold">{title}</span>
          <span className="min-w-[44px]" aria-hidden="true" />
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-2">
          <section className="paper-card rounded-md p-6 text-center">
            <h1 className="text-3xl font-bold tabular-nums">{correct} / {answered}</h1>
            <div className="mt-2 flex items-center justify-center gap-4 text-sm text-[var(--ink-muted)] tabular-nums">
              <span>{accuracy}% accuracy</span>
              <span>Best streak {bestStreak}</span>
            </div>
            {!skipSprintFinish && finishError && (
              <p role="alert" className="mt-3 text-sm text-[var(--accent-danger)]">
                {saveErrorText}{' '}
                <button type="button" className="font-semibold underline" onClick={() => void sendFinish()}>Retry</button>
              </p>
            )}
          </section>
          {missed.length > 0 && (
            <section className="paper-card rounded-md px-4">
              <h2 className="border-b border-[var(--border-subtle)] py-3 text-sm font-semibold text-[var(--ink-muted)]">{missedHeading}</h2>
              {starError}
              <ul className="divide-y divide-[var(--border-subtle)]">
                {missed.map((item, missedIndex) => {
                  const audioUrl = getAudioUrl(item)
                  return (
                    <li key={keyOf(item) ?? missedIndex} className="flex items-center gap-3 py-3">
                      <div className="min-w-0 flex-1 wrap-anywhere">{renderMissedContent(item)}</div>
                      {audioUrl && (
                        <button type="button" aria-label={'Play ' + getLemma(item)}
                          className="grid min-h-[44px] min-w-[44px] place-items-center text-[var(--ink-muted)]"
                          onClick={() => void audioPlayer.play(audioUrl)}>
                          <Icon name="sound" size={18} />
                        </button>
                      )}
                      {starButton(item)}
                    </li>
                  )
                })}
              </ul>
            </section>
          )}
        </div>
        <footer className="flex shrink-0 flex-col gap-2 py-2">
          {missed.length > 0 && (
            <button type="button" className={primary + ' w-full'} onClick={() => restart(missed)}>
              Practice {missed.length} again
            </button>
          )}
          <button type="button" onClick={() => restart()}
            className={missed.length ? 'frost frost-strong min-h-12 w-full rounded-md font-semibold' : primary + ' w-full'}>
            Play again
          </button>
          <Link to={backTo} className="inline-flex min-h-[44px] items-center justify-center text-sm font-medium text-[var(--ink-muted)] underline">
            {backLabel}
          </Link>
        </footer>
      </>
    )
  }

  const urgent = timed && remainingMs <= 5000
  const ratio = timed ? remainingMs / countdownMs : answered / items.length
  return (
    <>
      <header className="flex shrink-0 items-center justify-between gap-2 py-2">
        {back}
        {timed ? (
          <div className="flex items-center gap-3">
            <span className={'font-semibold tabular-nums ' + (urgent ? 'text-[var(--accent-terracotta)]' : '')}>
              {Math.ceil(remainingMs / 1000)}s
            </span>
            {streak > 1 && <span className="text-sm font-semibold text-[var(--accent-teal-ink)] tabular-nums">{streak}x</span>}
          </div>
        ) : <span className="text-sm font-semibold tabular-nums">{index + 1} / {items.length}</span>}
        <span className="min-w-[44px] text-right text-sm font-medium text-[var(--ink-muted)] tabular-nums">
          {correct}/{answered}
        </span>
      </header>
      <div className="h-1.5 w-full shrink-0 overflow-hidden rounded-pill bg-black/8">
        <span className={'block h-full origin-left transition-transform ' +
          (urgent ? 'bg-[var(--accent-terracotta)]' : 'bg-[var(--accent-teal)]')}
          style={{ transform: `scaleX(${ratio})` }} />
      </div>
      <Card key={index} item={current} index={index} inFeedback={inFeedback} syllableBreaks={syllableBreaks}
        answer={answer} replay={replay} starButton={starButton(current)} starError={starError} />
      {inFeedback && (
        <footer className="shrink-0 py-2">
          <button type="button" className={primary + ' w-full'} onClick={advance}>
            {props.continueLabel ?? (index + 1 === items.length ? 'Finish' : 'Next')}
          </button>
        </footer>
      )}
    </>
  )
}

export function DrillPanel({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="my-auto flex shrink-0 flex-col gap-3 py-3">{children}</div>
      </div>
      {actions && <footer className="shrink-0 py-2">{actions}</footer>}
    </>
  )
}

export function DrillAudioButton({ url, lemma, replay }: { url: string | null; lemma: string; replay: () => void }) {
  if (!url) return null
  return (
    <>
      <button type="button" aria-label={'Play ' + lemma} onClick={replay}
        className="frost frost-strong inline-flex min-h-[44px] items-center gap-1.5 rounded-pill px-4 text-sm font-medium text-[var(--ink)]">
        <Icon name="sound" size={16} /> NL
      </button>
      <AudioStatus url={url} />
    </>
  )
}

export function missedWord(item: { lemma: string; article: string | null; en: string }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {item.article && <ArticlePill article={item.article} />}
        <span lang="nl" className="font-semibold">{item.lemma}</span>
      </div>
      <p lang="en" className="mt-0.5 text-sm text-[var(--ink-muted)]">{item.en}</p>
    </>
  )
}
