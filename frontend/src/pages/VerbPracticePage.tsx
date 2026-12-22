import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { finishPracticeSession, getVerbPractice, newIdempotencyKey, updateWordFlags } from '../api/client'
import { audioPlayer } from '../audio/player'
import { AudioStatus } from '../components/AudioStatus'
import { Icon } from '../components/Icons'
import { LoadState, useLoad } from '../components/LoadState'
import { primary, useShortcuts } from '../components/StudySession'
import { invalidateStudyCache, recordStudyMutation, warmAudio } from '../session/cache'
import { getCachedProgress } from '../session/packStore'
import { usePreferences } from '../session/preferences'
import { buildSpellingHint, maxSpellingHints, type SpellingCheckResult } from '../session/spelling'
import { createStudyTimer } from '../session/timer'
import {
  buildVerbSession, checkVerbAnswer, primaryVerbTarget, sampleLocalVerbPractice,
  type VerbDrillCard, type VerbTense,
} from '../session/verbDrill'
import type { VerbPracticeItem } from '../types/api'

type ResultState = {
  check: SpellingCheckResult
  revealed: boolean
  typed: string
}

export function VerbPracticePage({ userId }: { userId: number }) {
  const [round, setRound] = useState(0)
  const [localItems, setLocalItems] = useState<VerbPracticeItem[] | null>(() => sampleLocalVerbPractice(userId, 15))

  function restart() {
    setLocalItems(sampleLocalVerbPractice(userId, 15))
    setRound(value => value + 1)
  }

  if (localItems !== null) {
    return <VerbSession key={round} userId={userId} items={localItems} onPlayAgain={restart} />
  }
  return <RemoteVerbPractice key={round} userId={userId} onPlayAgain={restart} />
}

function RemoteVerbPractice({ userId, onPlayAgain }: { userId: number; onPlayAgain: () => void }) {
  const load = useCallback(() => getVerbPractice(15), [])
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
  return <VerbSession userId={userId} items={data.items} onPlayAgain={onPlayAgain} />
}

function VerbSession({ userId, items, onPlayAgain }: { userId: number; items: VerbPracticeItem[]; onPlayAgain: () => void }) {
  const { autoPlay, syllableBreaks } = usePreferences()
  const formId = useId()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [cards] = useState(() => buildVerbSession(items))
  const [index, setIndex] = useState(0)
  const [input, setInput] = useState('')
  const [hintLevel, setHintLevel] = useState(0)
  const [result, setResult] = useState<ResultState | null>(null)
  const [answered, setAnswered] = useState(0)
  const [correct, setCorrect] = useState(0)
  const [streak, setStreak] = useState(0)
  const [bestStreak, setBestStreak] = useState(0)
  const [missed, setMissed] = useState<VerbDrillCard[]>([])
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

  const finished = cards.length > 0 && index >= cards.length
  const card = !finished ? cards[index] : undefined

  useEffect(() => {
    if (cards.length > 0) {
      warmAudio(cards.slice(index, index + 4).flatMap(entry => (entry.item.audio_word_url ? [entry.item.audio_word_url] : [])))
    }
  }, [cards, index])

  useEffect(() => {
    const url = card?.item.audio_word_url
    if (url && autoPlay === 'all' && !result) void audioPlayer.play(url)
    return audioPlayer.stop
  }, [card?.item.word_id, card?.item.audio_word_url, autoPlay, result])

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
    if (card?.item.audio_word_url) void audioPlayer.play(card.item.audio_word_url)
  }

  function recordMiss(missedCard: VerbDrillCard) {
    setStreak(0)
    setMissed(list => (list.some(entry => entry.item.word_id === missedCard.item.word_id) ? list : [...list, missedCard]))
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (finished || !card || result || !input.trim()) return
    audioPlayer.unlock()
    const check = checkVerbAnswer(input, card)
    setAnswered(value => value + 1)
    if (check.correct) {
      setCorrect(value => value + 1)
      setStreak(value => {
        const next = value + 1
        setBestStreak(best => Math.max(best, next))
        return next
      })
    } else {
      recordMiss(card)
    }
    setResult({ check, revealed: false, typed: input })
  }

  function reveal() {
    if (finished || !card || result) return
    audioPlayer.unlock()
    setAnswered(value => value + 1)
    recordMiss(card)
    setResult({ check: checkVerbAnswer('', card), revealed: true, typed: '' })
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

  if (!cards.length) {
    return (
      <section className="my-auto flex flex-col items-center gap-3">
        <h1 className="text-xl font-semibold">No verb cards yet</h1>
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
          <span className="text-sm font-semibold">Verbs</span>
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
              <h2 className="border-b border-[var(--border-subtle)] py-3 text-sm font-semibold text-[var(--ink-muted)]">Missed verbs</h2>
              {starError && <p role="alert" className="py-2 text-sm text-[var(--accent-danger)]">Could not update favorite. Try again.</p>}
              <ul className="divide-y divide-[var(--border-subtle)]">
                {missed.map(entry => {
                  const starred = !!starredIds[entry.item.word_id]
                  const url = entry.item.audio_word_url
                  return (
                    <li key={entry.item.word_id} className="flex items-center gap-3 py-3">
                      <div className="min-w-0 flex-1 wrap-anywhere">
                        <div className="flex flex-wrap items-baseline gap-2">
                          <span lang="nl" className="font-semibold">{entry.item.lemma}</span>
                          <span className="text-sm text-[var(--accent-terracotta)]">{entry.label}</span>
                          <span lang="nl" className="text-sm font-medium text-[var(--ink)]">
                            {primaryVerbTarget(entry.expected)}
                          </span>
                        </div>
                        <p lang="en" className="mt-0.5 text-sm text-[var(--ink-muted)]">{entry.item.en}</p>
                      </div>
                      {url && (
                        <button type="button" aria-label={'Play ' + entry.item.lemma}
                          className="grid min-h-[44px] min-w-[44px] place-items-center text-[var(--ink-muted)]"
                          onClick={() => void audioPlayer.play(url)}>
                          <Icon name="sound" size={18} />
                        </button>
                      )}
                      <button type="button"
                        aria-label={(starred ? 'Unstar ' : 'Star ') + entry.item.lemma}
                        aria-pressed={starred}
                        disabled={savingStarId === entry.item.word_id}
                        onClick={() => void toggleStar(entry.item.word_id)}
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

  const ratio = Math.max(0, Math.min(1, answered / cards.length))
  const targetHint = card ? primaryVerbTarget(card.expected) : ''
  const maxHints = maxSpellingHints(targetHint)
  const revealedHeadword = card && syllableBreaks && card.item.syllables ? card.item.syllables : card?.item.lemma ?? ''
  const starred = card ? !!starredIds[card.item.word_id] : false
  const conj = card?.item.conjugations
  const forms: Array<[VerbTense, string, string]> = conj ? [
    ['present_sg', 'Present', conj.present_sg],
    ['past_sg', 'Past sg.', conj.past_sg],
    ['past_pl', 'Past pl.', conj.past_pl],
    ['past_participle', 'Participle', conj.past_participle],
  ] : []

  return (
    <>
      <header className="flex shrink-0 items-center justify-between gap-2 py-2">
        <Link to="/practice" aria-label="Back to Practice" className="grid min-h-[44px] min-w-[44px] place-items-center">
          <Icon name="back" size={22} />
        </Link>
        <span className="text-sm font-semibold tabular-nums">{index + 1} / {cards.length}</span>
        <span className="min-w-[44px] text-right text-sm font-medium text-[var(--ink-muted)] tabular-nums">
          {correct}/{answered}
        </span>
      </header>
      <div className="h-1.5 w-full shrink-0 overflow-hidden rounded-pill bg-black/8">
        <span className="block h-full origin-left bg-[var(--accent-teal)] transition-transform"
          style={{ transform: `scaleX(${ratio})` }} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="my-auto flex flex-col gap-3 py-3">
          {card && !result && (
            <>
              <div className="frost frost-strong rounded-lg p-6 text-center">
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <h1 lang="nl" className="text-3xl font-bold wrap-anywhere sm:text-4xl">{card.item.lemma}</h1>
                  {card.item.is_reflexive && (
                    <span className="rounded-sm bg-black/5 px-2 py-0.5 text-sm font-medium text-[var(--ink-muted)]">zich</span>
                  )}
                </div>
                <p lang="en" className="mt-2 text-base text-[var(--ink-muted)] wrap-anywhere">{card.item.en}</p>
                {card.item.audio_word_url && (
                  <div className="mt-3 flex flex-col items-center gap-1">
                    <button type="button" aria-label={'Play ' + card.item.lemma} onClick={replay}
                      className="frost frost-strong inline-flex min-h-[44px] items-center gap-1.5 rounded-pill px-4 text-sm font-medium text-[var(--ink)]">
                      <Icon name="sound" size={16} /> NL
                    </button>
                    <AudioStatus url={card.item.audio_word_url} />
                  </div>
                )}
                <div className="mt-4 border-t border-black/10 pt-4">
                  <p className="text-sm font-semibold text-[var(--accent-terracotta)]">{card.label}</p>
                  <p lang="nl" className="mt-1 text-xl font-semibold text-[var(--ink)]">
                    {card.cue} <span className="text-[var(--ink-soft)]">___</span>
                  </p>
                  {hintLevel > 0 && (
                    <p lang="nl" className="mt-3 text-lg font-medium tracking-wider text-[var(--ink-muted)] wrap-anywhere">
                      {buildSpellingHint(targetHint, hintLevel)}
                    </p>
                  )}
                </div>
              </div>
              <form id={formId} onSubmit={submit} className="flex flex-col gap-2">
                <input ref={inputRef} value={input} onChange={event => setInput(event.target.value)}
                  lang="nl" type="text" autoComplete="off" autoCorrect="off" autoCapitalize="none"
                  spellCheck={false} enterKeyHint="done" aria-label={'Conjugate ' + card.item.lemma}
                  placeholder="Type verb form"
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
          {card && conj && result && (
            <div className="frost frost-strong flex flex-col gap-4 rounded-lg p-5">
              <div className="flex items-center justify-between gap-2">
                <span className={'text-sm font-semibold ' +
                  (result.check.correct ? 'text-[var(--accent-teal-ink)]' : 'text-[var(--accent-danger)]')}>
                  {result.check.correct ? 'Correct' : 'Missed'}
                </span>
                <button type="button"
                  aria-label={(starred ? 'Unstar ' : 'Star ') + card.item.lemma}
                  aria-pressed={starred}
                  disabled={savingStarId === card.item.word_id}
                  onClick={() => void toggleStar(card.item.word_id)}
                  className={'grid min-h-[44px] min-w-[44px] place-items-center disabled:opacity-50 ' +
                    (starred ? 'text-[var(--accent-amber)] [&_svg]:fill-[var(--accent-amber-bar)]' : 'text-[var(--ink-soft)]')}>
                  <Icon name="star" size={20} />
                </button>
              </div>
              <div>
                <h1 lang="nl" className="text-2xl font-bold wrap-anywhere sm:text-3xl">{revealedHeadword}</h1>
                <p className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-[var(--ink-muted)]">
                  <span>{conj.is_separable ? 'Separable verb' : 'Verb'}</span>
                  <strong lang="nl" className="font-semibold text-[var(--ink)]">{conj.auxiliary}</strong>
                  {card.item.is_reflexive && (
                    <span className="rounded-sm bg-black/5 px-2 font-medium text-[var(--ink)]">zich</span>
                  )}
                </p>
                {result.check.outcome === 'accent' && (
                  <p className="mt-2 text-sm text-[var(--ink-muted)]">
                    Exact spelling <strong lang="nl" className="font-semibold text-[var(--ink)]">{result.check.matchedTarget}</strong>
                  </p>
                )}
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
                    <span className="shrink-0 text-[var(--ink-muted)]">Form</span>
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
              <dl className="grid grid-cols-2 gap-2.5 border-t border-black/10 pt-3">
                {forms.map(([tenseKey, label, form]) => {
                  const active = tenseKey === card.tense
                  const tone = !active
                    ? ''
                    : result.check.correct
                      ? ' bg-[var(--surface-teal-soft)]'
                      : ' bg-[var(--surface-terracotta-soft)]'
                  return (
                    <div key={tenseKey} className={'rounded-sm px-2.5 py-1.5' + tone}>
                      <dt className="text-sm text-[var(--ink-muted)]">{label}</dt>
                      <dd lang="nl" className="font-semibold wrap-anywhere">{form}</dd>
                    </div>
                  )
                })}
              </dl>
              {card.item.audio_word_url && (
                <div className="flex flex-wrap items-center gap-3">
                  <button type="button" aria-label={'Play ' + card.item.lemma} onClick={replay}
                    className="frost frost-strong inline-flex min-h-[44px] items-center gap-1.5 rounded-pill px-4 text-sm font-medium text-[var(--ink)]">
                    <Icon name="sound" size={16} /> NL
                  </button>
                  <AudioStatus url={card.item.audio_word_url} />
                </div>
              )}
              {starError && <p role="alert" className="text-sm text-[var(--accent-danger)]">Could not update favorite. Try again.</p>}
            </div>
          )}
        </div>
      </div>
      <footer className="shrink-0 py-2">
        {result ? (
          <button type="button" className={primary + ' w-full'} onClick={advance}>
            {index + 1 >= cards.length ? 'Finish' : 'Next'}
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
