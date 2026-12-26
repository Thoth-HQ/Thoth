import { useT, localizeLabel } from '../i18n/messages'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, updateWordFlags } from '../api/client'
import { audioPlayer } from '../audio/player'
import { recordStudyMutation } from '../session/cache'
import { usePreferences } from '../session/preferences'
import type { ReviewRating, Word, WordExample } from '../types/api'
import { ExampleSentence, type Lookup } from './ExampleSentence'
import { LoadState } from './LoadState'
import { LookupSheet } from './LookupSheet'

export function useStudy(word: Word | undefined, revealed: boolean, userId?: number) {
  const t = useT()
  const { autoPlay } = usePreferences()
  const [token, setToken] = useState('')
  const [error, setError] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 2500)
    return () => window.clearTimeout(timer)
  }, [notice])
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const url = word?.audio_word_url
  const lemma = word?.lemma

  function replay() {
    if (lemma) void audioPlayer.play(url, { text: lemma })
  }

  useEffect(() => {
    if (lemma && autoPlay === 'all') void audioPlayer.play(url, { text: lemma })
    return audioPlayer.stop
  }, [word?.id, url, lemma, revealed, autoPlay])

  async function save(action: () => Promise<void>, onConflict?: () => void | Promise<void>) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError(false)
    try {
      await action()
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409 && onConflict) await onConflict()
      else setError(true)
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  function flags(current: Word, favorite: (value: boolean) => void, mastered: () => void) {
    return {
      busy,
      isFavorite: current.is_favorite,
      onFavorite: () => save(async () => {
        const result = await updateWordFlags(current.id, { is_favorite: !current.is_favorite })
        recordStudyMutation({
          word_id: result.word_id ?? current.id,
          status: result.status,
          is_favorite: result.is_favorite,
          sync_seq: result.sync_seq,
        })
        favorite(result.is_favorite)
      }),
      onMastered: () => save(async () => {
        const result = await updateWordFlags(current.id, { mastered: true })
        recordStudyMutation({
          word_id: result.word_id ?? current.id,
          status: result.status ?? 'mastered',
          is_favorite: result.is_favorite,
          sync_seq: result.sync_seq,
        })
        mastered()
      }),
    }
  }

  return {
    busy, save, flags, setNotice, replay, lookup: setToken, blocked: busy || !!token,
    clearError: () => setError(false),
    feedback: <>
      {notice && <p role="status" className="text-center">{notice}</p>}
      {error && <p className="py-2 text-center text-[var(--accent-danger)]" role="alert">{t('Could not save. Try again.')}</p>}
      {token && <LookupSheet token={token} userId={userId} onClose={() => setToken('')} />}
    </>,
  }
}

export function useShortcuts(blocked: boolean, actions: Record<string, (() => void) | undefined>) {
  const latest = useRef({ blocked, actions })
  useLayoutEffect(() => {
    latest.current = { blocked, actions }
  })
  useLayoutEffect(() => {
    function press(event: KeyboardEvent) {
      const { blocked: isBlocked, actions: current } = latest.current
      if (isBlocked || event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return
      if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]')) return
      const key = event.key.toLowerCase()
      if ((key === ' ' || key === 'enter') && event.target instanceof Element && event.target.closest('a,button')) return
      if (!Object.hasOwn(current, key) || !current[key]) return
      event.preventDefault()
      current[key]()
    }
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [])
}

export function SessionState({ failed, retry, complete }: {
  failed: boolean; retry: () => void; complete?: 'learn' | 'review'
}) {
  const t = useT()
  const title = complete === 'learn'
    ? t('All new words done for today')
    : t('All due reviews done for today')
  return (
    <section className="my-auto flex flex-col items-center gap-3">
      {complete ? <>
        <h1 className="text-xl font-semibold">{title}</h1>
        {complete === 'learn' && <Link to="/review" onClick={audioPlayer.unlock}
          className="frost frost-strong flex items-center rounded-md px-5 font-semibold">{t('Go to Review')}</Link>}
      </> : <LoadState failed={failed} retry={retry} />}
      <Link to="/" className="inline-flex items-center text-sm font-medium text-[var(--ink-muted)] underline">{t('Back to Home')}</Link>
    </section>
  )
}

export function Context({ example, onLookup, hint, showMask }: { showMask?: boolean; example?: WordExample; onLookup: Lookup; hint?: string }) {
  return (
    <>
      {(showMask || hint) && <div className="frost flex min-h-24 flex-col justify-center gap-3 rounded-md p-5">
        {hint ? <strong>{hint}</strong> : <>
          <span className="h-3 w-3/4 rounded-pill bg-black/10" />
          <span className="h-3 w-1/2 rounded-pill bg-black/10" />
        </>}
      </div>}
      {example && <div className="frost rounded-md p-4"><ExampleSentence example={example} onLookup={onLookup} /></div>}
    </>
  )
}

export const primary = 'min-h-14 rounded-md bg-[var(--action-primary)] px-4 font-semibold text-white disabled:opacity-60'
const colors = {
  good: 'bg-[var(--accent-teal)]',
  hard: 'bg-[var(--accent-amber-bar)]',
  again: 'bg-[var(--accent-danger-bar)]',
}

export function RatingButton({ label, rating, interval, disabled, onClick }: {
  label: string; rating: ReviewRating; interval?: string; disabled: boolean; onClick: () => void
}) {
  const { language } = usePreferences()
  const units: Record<string, string> = { d: '天', w: '周', mo: '个月', y: '年' }
  const duration = language === 'zh' ? interval?.replace(/(mo|d|w|y)$/, unit => units[unit]) : interval
  return (
    <button disabled={disabled} onClick={onClick}
      className="frost frost-strong flex min-h-16 flex-col items-center justify-center gap-1 rounded-md p-3 disabled:opacity-60">
      <span className="font-semibold">{localizeLabel(label)}</span>
      {interval && <span className="text-sm text-[var(--ink-muted)]">{duration}</span>}
      <span className={'h-1 w-10 rounded-pill ' + colors[rating]} />
    </button>
  )
}
