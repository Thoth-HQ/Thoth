import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { finishPracticeSession, getSpellingPractice, newIdempotencyKey, updateWordFlags } from '../api/client'
import { audioPlayer } from '../audio/player'
import { AudioStatus } from '../components/AudioStatus'
import { Icon } from '../components/Icons'
import { LoadState, useLoad } from '../components/LoadState'
import { primary, useShortcuts } from '../components/StudySession'
import { ArticlePill } from '../components/WordDetail'
import { invalidateStudyCache, recordStudyMutation, warmAudio } from '../session/cache'
import { getCachedProgress } from '../session/packStore'
import { usePreferences } from '../session/preferences'
import {
  buildSpellingHint, checkSpelling, maxSpellingHints, sampleLocalSpelling, type SpellingCheckResult,
} from '../session/spelling'
import { createStudyTimer } from '../session/timer'
import type { SpellingPracticeItem } from '../types/api'

type ResultState = {
  check: SpellingCheckResult
  revealed: boolean
  typed: string
}

export function SpellingPage({ userId }: { userId: number }) {
  const [round, setRound] = useState(0)
  const [localItems, setLocalItems] = useState<SpellingPracticeItem[] | null>(() => sampleLocalSpelling(userId, 15))

  function restart() {
    setLocalItems(sampleLocalSpelling(userId, 15))
    setRound(value => value + 1)
  }

  if (localItems !== null) {
    return <SpellingSession key={round} userId={userId} items={localItems} onPlayAgain={restart} />
  }
  return <RemoteSpelling key={round} userId={userId} onPlayAgain={restart} />
}

function RemoteSpelling({ userId, onPlayAgain }: { userId: number; onPlayAgain: () => void }) {
  const load = useCallback(() => getSpellingPractice(15), [])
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
  return <SpellingSession userId={userId} items={data.items} onPlayAgain={onPlayAgain} />
}

function SpellingSession({ userId, items, onPlayAgain }: { userId: number; items: SpellingPracticeItem[]; onPlayAgain: () => void }) {
  const { autoPlay, syllableBreaks } = usePreferences()
  const formId = useId()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [index, setIndex] = useState(0)
  const [input, setInput] = useState('')
  const [hintLevel, setHintLevel] = useState(0)
  const [result, setResult] = useState<ResultState | null>(null)
  const [answered, setAnswered] = useState(0)
  const [correct, setCorrect] = useState(0)
  const [streak, setStreak] = useState(0)
  const [bestStreak, setBestStreak] = useState(0)
  const [missed, setMissed] = useState<SpellingPracticeItem[]>([])
  const [starredIds, setStarredIds] = useState<Record<number, boolean>>(() =>
    Object.fromEntries(items.filter(item => getCachedProgress(userId, item.word_id)?.is_favorite).map(item => [item.word_id, true])))
  const [savingStarId, setSavingStarId] = useState<number | null>(null)
  const [starError, setStarError] = useState(false)
  const [finishError, setFinishError] = useState(false)

  const finishPendingRef = useRef<{ key: string; durationMs: number } | null>(null)
  const finishSentRef = useRef(false)
  const finishInFlightRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof createStudyTimer> | null>(null)

  useEffect(() => {
    const timer = createStudyTimer()
    timerRef.current = timer
    return () => {
      timer.dispose()
      if (timerRef.current === timer) timerRef.current = null
    }
  }, [])

  const finished = items.length > 0 && index >= items.length
  const current = !finished ? items[index] : undefined

  useEffect(() => {
    if (items.length > 0) {
      warmAudio(items.slice(index, index + 4).flatMap(item => (item.audio_word_url ? [item.audio_word_url] : [])))
    }
  }, [items, index])

  useEffect(() => {
    const url = current?.audio_word_url
    if (url && autoPlay === 'all' && !result) void audioPlayer.play(url)
    return audioPlayer.stop
  }, [current?.word_id, current?.audio_word_url, autoPlay, result])

  const sendFinish = useCallback(async () => {
    if (answered === 0 || finishSentRef.current || finishInFlightRef.current) return
    finishInFlightRef.current = true
    finishPendingRef.current ??= {
      key: newIdempotencyKey(),
      durationMs: Math.max(0, timerRef.current?.readMs() ?? 0),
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
    if (finished && answered > 0 && !finishSentRef.current) void sendFinish()
  }, [finished, answered, sendFinish])

  function replay() {
    if (current?.audio_word_url) void audioPlayer.play(current.audio_word_url)
  }

  function recordMiss(word: SpellingPracticeItem) {
    setStreak(0)
    setMissed(list => (list.some(entry => entry.word_id === word.word_id) ? list : [...list, word]))
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (finished || !current || result || !input.trim()) return
    audioPlayer.unlock()
    const check = checkSpelling(input, current)
    setAnswered(value => value + 1)
    if (check.correct) {
      setCorrect(value => value + 1)
      setStreak(value => {
        const next = value + 1
        setBestStreak(best => Math.max(best, next))
        return next
      })
    } else {
      recordMiss(current)
    }
    setResult({ check, revealed: false, typed: input })
  }

  function reveal() {
    if (finished || !current || result) return
    audioPlayer.unlock()
    setAnswered(value => value + 1)
    recordMiss(current)
    setResult({ check: checkSpelling('', current), revealed: true, typed: '' })
  }

  function advance() {
    if (!result) return
    setResult(null)
    setStarError(false)
    setInput('')
    setHintLevel(0)
    setIndex(value => value + 1)
    window.requestAnimationFrame(() => inputRef.current?.focus())
  }

  async function toggleStar(wordId: number) {
    if (savingStarId !== null) return
    setSavingStarId(wordId)
    setStarError(false)
    try {
      const nextFavorite = !starredIds[wordId]
      const saved = await updateWordFlags(wordId, { is_favorite: nextFavorite })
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

  useShortcuts(finished || !result, { ' ': advance, enter: advance, r: replay })

  if (!items.length) {
    return (
      <section className="my-auto flex flex-col items-center gap-3">
        <h1 className="text-xl font-semibold">No spelling cards yet</h1>
        <Link to="/practice" className="text-sm font-medium text-[var(--ink-muted)] underline">Back to Practice</Link>
      </section>
    )
  }

  if (finished) {
    const accuracy = answered > 0 ? Math.round((correct / answered) * 100) : 0
    return (
      <>
        <header className="flex shrink-0 items-center justify-between gap-2 py-2">
          <Link to="/practice" aria-label="Back to Practice" className="grid min-h-[44px] min-w-[44px] place-items-center">
            <Icon name="back" size={22} />
          </Link>
          <span className="text-sm font-semibold">Spelling</span>
          <span className="min-w-[44px]" aria-hidden="true" />
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-2">
          <section className="paper-card rounded-md p-6 text-center">
            <h1 className="text-3xl font-bold tabular-nums">{correct} / {answered}</h1>
            <div className="mt-2 flex items-center justify-center gap-4 text-sm text-[var(--ink-muted)] tabular-nums">
              <span>{accuracy}% accuracy</span>
              <span>Best streak {bestStreak}</span>
            </div>
            {finishError && (
              <p role="alert" className="mt-3 text-sm text-[var(--accent-danger)]">
                Could not save session.{' '}
                <button type="button" className="font-semibold underline" onClick={() => void sendFinish()}>Retry</button>
              </p>
            )}
          </section>
          {missed.length > 0 && (
            <section className="paper-card rounded-md px-4">
              <h2 className="border-b border-[var(--border-subtle)] py-3 text-sm font-semibold text-[var(--ink-muted)]">Missed words</h2>
              {starError && <p role="alert" className="py-2 text-sm text-[var(--accent-danger)]">Could not update favorite. Try again.</p>}
              <ul className="divide-y divide-[var(--border-subtle)]">
                {missed.map(item => {
                  const starred = !!starredIds[item.word_id]
                  return (
                    <li key={item.word_id} className="flex items-center gap-3 py-3">
                      <div className="min-w-0 flex-1 wrap-anywhere">
                        <div className="flex flex-wrap items-center gap-2">
                          {item.article && <ArticlePill article={item.article} />}
                          <span lang="nl" className="font-semibold">{item.lemma}</span>
                        </div>
                        <p lang="en" className="mt-0.5 text-sm text-[var(--ink-muted)]">{item.en}</p>
                      </div>
                      {item.audio_word_url && (
                        <button type="button" aria-label={'Play ' + item.lemma}
                          className="grid min-h-[44px] min-w-[44px] place-items-center text-[var(--ink-muted)]"
                          onClick={() => void audioPlayer.play(item.audio_word_url)}>
                          <Icon name="sound" size={18} />
                        </button>
                      )}
                      <button type="button"
                        aria-label={(starred ? 'Unstar ' : 'Star ') + item.lemma}
                        aria-pressed={starred}
                        disabled={savingStarId === item.word_id}
                        onClick={() => void toggleStar(item.word_id)}
                        className={'grid min-h-[44px] min-w-[44px] place-items-center disabled:opacity-50 ' +
                          (starred ? 'text-[var(--accent-amber)] [&_svg]:fill-[var(--accent-amber-bar)]' : 'text-[var(--ink-soft)]')}>
                        <Icon name="star" size={20} />
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}
        </div>
        <footer className="flex shrink-0 flex-col gap-2 py-2">
          <button type="button" className={primary + ' w-full'} onClick={onPlayAgain}>Play again</button>
          <Link to="/practice" className="inline-flex min-h-[44px] items-center justify-center text-sm font-medium text-[var(--ink-muted)] underline">
            Back to Practice
          </Link>
        </footer>
      </>
    )
  }

  const ratio = Math.max(0, Math.min(1, answered / items.length))
  const maxHints = current ? maxSpellingHints(current.lemma) : 0
  const revealedHeadword = current && syllableBreaks && current.syllables ? current.syllables : current?.lemma ?? ''
  const starred = current ? !!starredIds[current.word_id] : false

  return (
    <>
      <header className="flex shrink-0 items-center justify-between gap-2 py-2">
        <Link to="/practice" aria-label="Back to Practice" className="grid min-h-[44px] min-w-[44px] place-items-center">
          <Icon name="back" size={22} />
        </Link>
        <span className="text-sm font-semibold tabular-nums">{index + 1} / {items.length}</span>
        <span className="min-w-[44px] text-right text-sm font-medium text-[var(--ink-muted)] tabular-nums">
          {correct}/{answered}
        </span>
      </header>
      <div className="h-1.5 w-full shrink-0 overflow-hidden rounded-pill bg-black/8">
        <span className="block h-full origin-left bg-[var(--accent-teal)] transition-transform"
          style={{ transform: `scaleX(${ratio})` }} />
      </div>
      <div className="my-auto flex flex-col gap-3 py-4">
        {current && !result && (
          <>
            <div className="frost frost-strong rounded-lg p-6 text-center">
              <div className="flex flex-col items-center gap-1.5">
                <button type="button" aria-label="Play audio" onClick={replay}
                  className="frost frost-strong inline-flex min-h-[56px] items-center gap-2 rounded-pill px-6 text-base font-semibold text-[var(--ink)]">
                  <Icon name="sound" size={20} /> Listen
                </button>
                <AudioStatus url={current.audio_word_url} />
              </div>
              {current.pos && <p className="mt-4 text-sm font-medium text-[var(--ink-muted)]">{current.pos}</p>}
              <p lang="en" className={(current.pos ? 'mt-1 ' : 'mt-4 ') + 'text-xl font-semibold wrap-anywhere'}>{current.en}</p>
              {hintLevel > 0 && (
                <p lang="nl" className="mt-4 text-lg font-medium tracking-wider text-[var(--ink-muted)] wrap-anywhere">
                  {buildSpellingHint(current.lemma, hintLevel)}
                </p>
              )}
            </div>
            <form id={formId} onSubmit={submit} className="flex flex-col gap-2">
              <input ref={inputRef} value={input} onChange={event => setInput(event.target.value)}
                lang="nl" type="text" autoComplete="off" autoCorrect="off" autoCapitalize="none"
                spellCheck={false} enterKeyHint="done" aria-label="Spell the Dutch word" placeholder="Type Dutch word"
                className="frost frost-strong min-h-[52px] w-full rounded-md px-4 text-center text-base font-medium text-[var(--ink)] placeholder:text-[var(--ink-soft)]" />
              <div className="flex items-center justify-between gap-2 px-1">
                <button type="button" disabled={hintLevel >= maxHints} onClick={() => setHintLevel(value => value + 1)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 px-2 text-sm font-medium text-[var(--ink-muted)] disabled:opacity-40">
                  <Icon name="bulb" size={16} /> Hint
                </button>
                <button type="button" onClick={reveal}
                  className="inline-flex min-h-[44px] items-center px-2 text-sm font-medium text-[var(--ink-muted)]">
                  Show answer
                </button>
              </div>
            </form>
          </>
        )}
        {current && result && (
          <div className="frost frost-strong flex flex-col gap-4 rounded-lg p-5">
            <div className="flex items-center justify-between gap-2">
              <span className={'text-sm font-semibold ' +
                (result.check.correct ? 'text-[var(--accent-teal-ink)]' : 'text-[var(--accent-danger)]')}>
                {result.check.correct ? 'Correct' : 'Missed'}
              </span>
              <button type="button"
                aria-label={(starred ? 'Unstar ' : 'Star ') + current.lemma}
                aria-pressed={starred}
                disabled={savingStarId === current.word_id}
                onClick={() => void toggleStar(current.word_id)}
                className={'grid min-h-[44px] min-w-[44px] place-items-center disabled:opacity-50 ' +
                  (starred ? 'text-[var(--accent-amber)] [&_svg]:fill-[var(--accent-amber-bar)]' : 'text-[var(--ink-soft)]')}>
                <Icon name="star" size={20} />
              </button>
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 lang="nl" className="min-w-0 text-3xl font-bold wrap-anywhere sm:text-4xl">{revealedHeadword}</h1>
                {current.article && <ArticlePill article={current.article} />}
              </div>
              {result.check.outcome === 'accent' && (
                <p className="mt-2 text-sm text-[var(--ink-muted)]">
                  Exact spelling <strong lang="nl" className="font-semibold text-[var(--ink)]">{result.check.matchedTarget}</strong>
                </p>
              )}
              <p lang="en" className="mt-2 text-base text-[var(--ink-muted)] wrap-anywhere">{current.en}</p>
            </div>
            {!result.check.correct && !result.revealed && result.typed.trim() && (
              <div className="flex flex-col gap-2 border-t border-black/10 pt-3 text-sm">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="shrink-0 text-[var(--ink-muted)]">Your answer</span>
                  <span lang="nl" className="text-right font-medium wrap-anywhere">
                    {result.check.diff.typed.map((cell, i) => (
                      <span key={i} className={cell.status === 'wrong' ? 'font-semibold text-[var(--accent-danger)] line-through' : undefined}>
                        {cell.char}
                      </span>
                    ))}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="shrink-0 text-[var(--ink-muted)]">Spelling</span>
                  <span lang="nl" className="text-right font-medium wrap-anywhere">
                    {result.check.diff.expected.map((cell, i) => (
                      <span key={i} className={cell.status === 'missing' ? 'font-semibold text-[var(--accent-teal-ink)] underline decoration-2' : undefined}>
                        {cell.char}
                      </span>
                    ))}
                  </span>
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" aria-label={'Play ' + current.lemma} onClick={replay}
                className="frost frost-strong inline-flex min-h-[44px] items-center gap-1.5 rounded-pill px-4 text-sm font-medium text-[var(--ink)]">
                <Icon name="sound" size={16} /> NL
              </button>
              <AudioStatus url={current.audio_word_url} />
            </div>
            {starError && <p role="alert" className="text-sm text-[var(--accent-danger)]">Could not update favorite. Try again.</p>}
          </div>
        )}
      </div>
      <footer className="shrink-0 py-2">
        {result ? (
          <button type="button" className={primary + ' w-full'} onClick={advance}>
            {index + 1 >= items.length ? 'Finish' : 'Next'}
          </button>
        ) : (
          <button type="submit" form={formId} disabled={!input.trim()} className={primary + ' w-full'}>
            Check
          </button>
        )}
      </footer>
    </>
  )
}
