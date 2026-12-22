import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { finishArticleSprint, getArticlePractice, newIdempotencyKey, updateWordFlags } from '../api/client'
import { audioPlayer } from '../audio/player'
import { AudioStatus } from '../components/AudioStatus'
import { Icon } from '../components/Icons'
import { LoadState, useLoad } from '../components/LoadState'
import { primary, useShortcuts } from '../components/StudySession'
import { ArticlePill } from '../components/WordDetail'
import { getArticleHint, sampleLocalArticleSprint } from '../session/articleRules'
import { invalidateStudyCache, recordStudyMutation, warmAudio } from '../session/cache'
import { getCachedProgress } from '../session/packStore'
import { usePreferences } from '../session/preferences'
import { createStudyTimer } from '../session/timer'
import type { ArticlePracticeItem } from '../types/api'

const SPRINT_SECONDS = 30
const SPRINT_MS = SPRINT_SECONDS * 1000

type MistakeState = {
  item: ArticlePracticeItem
  chosen: 'de' | 'het'
  hint: string | null
}

type MissedEntry = {
  item: ArticlePracticeItem
  starred: boolean
}

export function ArticleSprintPage({ userId }: { userId: number }) {
  const [round, setRound] = useState(0)
  const [localItems, setLocalItems] = useState<ArticlePracticeItem[] | null>(() => sampleLocalArticleSprint(userId, 30))

  function restart() {
    setLocalItems(sampleLocalArticleSprint(userId, 30))
    setRound(value => value + 1)
  }

  if (localItems !== null) {
    return <SprintSession key={round} userId={userId} items={localItems} onPlayAgain={restart} />
  }
  return <RemoteArticleSprint key={round} userId={userId} onPlayAgain={restart} />
}

function RemoteArticleSprint({ userId, onPlayAgain }: { userId: number; onPlayAgain: () => void }) {
  const load = useCallback(() => getArticlePractice(30), [])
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
  return <SprintSession userId={userId} items={data.items} onPlayAgain={onPlayAgain} />
}

function SprintSession({ userId, items, onPlayAgain }: { userId: number; items: ArticlePracticeItem[]; onPlayAgain: () => void }) {
  const { autoPlay, syllableBreaks } = usePreferences()
  const [index, setIndex] = useState(0)
  const [remainingMs, setRemainingMs] = useState(SPRINT_MS)
  const [answered, setAnswered] = useState(0)
  const [correct, setCorrect] = useState(0)
  const [streak, setStreak] = useState(0)
  const [bestStreak, setBestStreak] = useState(0)
  const [mistake, setMistake] = useState<MistakeState | null>(null)
  const [missed, setMissed] = useState<MissedEntry[]>([])
  const [finishError, setFinishError] = useState(false)
  const [savingStarId, setSavingStarId] = useState<number | null>(null)
  const [starError, setStarError] = useState(false)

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

  const finished = items.length > 0 && (remainingMs <= 0 || index >= items.length)
  const current = !finished ? items[index] : undefined

  useEffect(() => {
    if (items.length > 0) {
      warmAudio(items.slice(index, index + 4).flatMap(item => (item.audio_word_url ? [item.audio_word_url] : [])))
    }
  }, [items, index])

  useEffect(() => {
    if (finished || mistake || items.length === 0) return
    const timer = window.setInterval(() => {
      if (document.hidden) return
      setRemainingMs(ms => Math.max(0, ms - 100))
    }, 100)
    return () => window.clearInterval(timer)
  }, [finished, mistake, items.length])

  useEffect(() => {
    const url = current?.audio_word_url
    if (url && autoPlay === 'all' && !mistake) void audioPlayer.play(url)
    return audioPlayer.stop
  }, [current?.word_id, current?.audio_word_url, autoPlay, mistake])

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
      await finishArticleSprint({ total: answered, correct, duration_ms: durationMs }, key)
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

  function pick(choice: 'de' | 'het') {
    if (finished || !current || mistake) return
    audioPlayer.unlock()
    setAnswered(value => value + 1)
    if (choice === current.article) {
      setCorrect(value => value + 1)
      setStreak(value => {
        const next = value + 1
        setBestStreak(best => Math.max(best, next))
        return next
      })
      setIndex(value => value + 1)
      return
    }
    setStreak(0)
    setMissed(list => (list.some(entry => entry.item.word_id === current.word_id)
      ? list
      : [...list, { item: current, starred: Boolean(getCachedProgress(userId, current.word_id)?.is_favorite) }]))
    setMistake({ item: current, chosen: choice, hint: getArticleHint(current.lemma, current.article) })
  }

  function continueFromMistake() {
    if (!mistake) return
    setMistake(null)
    setIndex(value => value + 1)
  }

  async function toggleMissedStar(wordId: number) {
    const target = missed.find(entry => entry.item.word_id === wordId)
    if (!target || savingStarId !== null) return
    setSavingStarId(wordId)
    setStarError(false)
    try {
      const result = await updateWordFlags(wordId, { is_favorite: !target.starred })
      recordStudyMutation({
        word_id: result.word_id ?? wordId,
        status: result.status,
        is_favorite: result.is_favorite,
        sync_seq: result.sync_seq,
      })
      setMissed(list => list.map(entry => entry.item.word_id === wordId
        ? { ...entry, starred: result.is_favorite }
        : entry))
    } catch {
      setStarError(true)
    } finally {
      setSavingStarId(null)
    }
  }

  useShortcuts(finished || !current, mistake
    ? { ' ': continueFromMistake, enter: continueFromMistake, r: replay }
    : { d: () => pick('de'), '1': () => pick('de'), h: () => pick('het'), '2': () => pick('het'), r: replay })

  if (!items.length) {
    return (
      <section className="my-auto flex flex-col items-center gap-3">
        <h1 className="text-xl font-semibold">No noun cards yet</h1>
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
          <span className="text-sm font-semibold">de/het Sprint</span>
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
                Could not save sprint.{' '}
                <button type="button" className="font-semibold underline" onClick={() => void sendFinish()}>Retry</button>
              </p>
            )}
          </section>
          {missed.length > 0 && (
            <section className="paper-card rounded-md px-4">
              <h2 className="border-b border-[var(--border-subtle)] py-3 text-sm font-semibold text-[var(--ink-muted)]">Missed words</h2>
              {starError && <p role="alert" className="py-2 text-sm text-[var(--accent-danger)]">Could not update favorite. Try again.</p>}
              <ul className="divide-y divide-[var(--border-subtle)]">
                {missed.map(({ item, starred }) => (
                  <li key={item.word_id} className="flex items-center gap-3 py-3">
                    <div className="min-w-0 flex-1 wrap-anywhere">
                      <div className="flex flex-wrap items-center gap-2">
                        <ArticlePill article={item.article} />
                        <span lang="nl" className="font-semibold">{item.lemma}</span>
                      </div>
                      <p lang="en" className="mt-0.5 text-sm text-[var(--ink-muted)]">{item.en}</p>
                    </div>
                    {item.audio_word_url && (
                      <button type="button" aria-label={'Play ' + item.lemma}
                        className="grid min-h-[44px] min-w-[44px] place-items-center text-[var(--ink-muted)]"
                        onClick={() => void audioPlayer.play(item.audio_word_url!)}>
                        <Icon name="sound" size={18} />
                      </button>
                    )}
                    <button type="button"
                      aria-label={(starred ? 'Unstar ' : 'Star ') + item.lemma}
                      aria-pressed={starred}
                      disabled={savingStarId === item.word_id}
                      onClick={() => void toggleMissedStar(item.word_id)}
                      className={'grid min-h-[44px] min-w-[44px] place-items-center disabled:opacity-50 ' +
                        (starred ? 'text-[var(--accent-amber)] [&_svg]:fill-[var(--accent-amber-bar)]' : 'text-[var(--ink-soft)]')}>
                      <Icon name="star" size={20} />
                    </button>
                  </li>
                ))}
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

  const headword = syllableBreaks && current?.syllables ? current.syllables : current?.lemma ?? ''
  const ratio = Math.max(0, Math.min(1, remainingMs / SPRINT_MS))

  return (
    <>
      <header className="flex shrink-0 items-center justify-between gap-2 py-2">
        <Link to="/practice" aria-label="Back to Practice" className="grid min-h-[44px] min-w-[44px] place-items-center">
          <Icon name="back" size={22} />
        </Link>
        <div className="flex items-center gap-3">
          <span className={'font-semibold tabular-nums ' + (remainingMs <= 5000 ? 'text-[var(--accent-terracotta)]' : '')}>
            {Math.ceil(remainingMs / 1000)}s
          </span>
          {streak > 1 && <span className="text-sm font-semibold text-[var(--accent-teal-ink)] tabular-nums">{streak}x</span>}
        </div>
        <span className="min-w-[44px] text-right text-sm font-medium text-[var(--ink-muted)] tabular-nums">
          {correct}/{answered}
        </span>
      </header>
      <div className="h-1.5 w-full shrink-0 overflow-hidden rounded-pill bg-black/8">
        <span className={'block h-full origin-left transition-transform ' +
          (remainingMs <= 5000 ? 'bg-[var(--accent-terracotta)]' : 'bg-[var(--accent-teal)]')}
          style={{ transform: `scaleX(${ratio})` }} />
      </div>
      <div className="my-auto flex flex-col gap-3 py-4">
        {current && (
          <div className="frost frost-strong rounded-lg p-6 text-center">
            <h1 lang="nl" className="text-3xl font-bold wrap-anywhere sm:text-4xl">{headword}</h1>
            <p lang="en" className="mt-2 text-lg text-[var(--ink-muted)] wrap-anywhere">{current.en}</p>
            {current.audio_word_url && (
              <div className="mt-4 flex flex-col items-center gap-1">
                <button type="button" aria-label={'Play ' + current.lemma}
                  onClick={() => void audioPlayer.play(current.audio_word_url!)}
                  className="frost frost-strong inline-flex min-h-[44px] items-center gap-1.5 rounded-pill px-4 text-sm font-medium text-[var(--ink)]">
                  <Icon name="sound" size={16} /> NL
                </button>
                <AudioStatus url={current.audio_word_url} />
              </div>
            )}
          </div>
        )}
        {mistake && (
          <div className="frost frost-strong rounded-md p-4">
            <div className="flex items-center gap-2">
              <ArticlePill article={mistake.item.article} />
              <strong lang="nl" className="text-base font-semibold">{mistake.item.lemma}</strong>
            </div>
            {mistake.hint && <p className="mt-1.5 text-sm text-[var(--ink-muted)]">{mistake.hint}</p>}
          </div>
        )}
      </div>
      <footer className="shrink-0 py-2">
        {mistake ? (
          <button type="button" className={primary + ' w-full'} onClick={continueFromMistake}>Continue</button>
        ) : (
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
        )}
      </footer>
    </>
  )
}
