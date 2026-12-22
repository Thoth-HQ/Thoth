import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useInRouterContext, useNavigate } from 'react-router-dom'
import { ApiError, lookupAudio, lookupWord, searchCorpus, updateWordFlags } from '../api/client'
import { audioPlayer } from '../audio/player'
import { recordStudyMutation } from '../session/cache'
import { getCachedProgress } from '../session/packStore'
import type { LookupResult } from '../types/api'
import { AddToDeckSheet } from './AddToDeckSheet'
import { AudioStatus } from './AudioStatus'
import { CorpusExamples, useCorpusFeed } from './CorpusExamples'
import { Icon } from './Icons'
import { useLoad } from './LoadState'
import { ArticlePill, Senses } from './WordDetail'

type Props = { token: string; userId?: number; onClose: () => void; onWordChanged?: () => void }

export function LookupSheet({ token, userId, onClose, onWordChanged }: Props) {
  return <Dialog key={token} token={token} userId={userId} onClose={onClose} onWordChanged={onWordChanged} />
}

function Dialog({ token, userId, onClose, onWordChanged }: Props) {
  const [query, setQuery] = useState(token)
  const [deckWord, setDeckWord] = useState<{ id: number; lemma: string } | null>(null)
  const ref = useRef<HTMLDialogElement>(null)
  const title = useId()
  const closed = useRef(false)
  const close = useCallback(() => {
    if (closed.current) return
    closed.current = true
    onClose()
  }, [onClose])
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = ref.current!
    if (dialog.showModal) dialog.showModal()
    else dialog.open = true
    dialog.querySelector('button')?.focus()
    return () => {
      dialog.close?.()
      previous?.focus?.()
    }
  }, [])
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (deckWord) return
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [close, deckWord])

  return (
    <>
      <dialog role="dialog" aria-modal="true" aria-labelledby={title} ref={ref} onCancel={event => {
        event.preventDefault()
        if (!deckWord) close()
      }} onClick={event => {
        if (event.target === event.currentTarget) close()
      }}
        className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none bg-transparent text-[var(--ink)] backdrop:bg-black/25">
        <section className="frost frost-strong absolute inset-x-0 bottom-0 z-10 mx-auto flex max-h-[72dvh] max-w-2xl flex-col rounded-t-lg p-5 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          <div aria-hidden="true" className="mx-auto mb-3 h-1 w-10 shrink-0 rounded-pill bg-black/15" />
          <header className="flex items-center justify-between gap-3">
            <h2 id={title} className="wrap-anywhere text-[var(--ink-muted)]">Lookup {query}</h2>
            <button type="button" aria-label="Close" onClick={close} className="grid place-items-center"><Icon name="close" /></button>
          </header>
          <Result key={query} query={query} userId={userId} select={setQuery} onWordChanged={onWordChanged} onAddToDeck={setDeckWord} onClose={close} />
        </section>
      </dialog>
      {deckWord && <AddToDeckSheet word={deckWord} userId={userId} onClose={() => setDeckWord(null)} />}
    </>
  )
}

function LookupCorpusPanel({ lemma, wordId, onSelect }: {
  lemma: string
  wordId?: number
  onSelect: (query: string) => void
}) {
  const [open, setOpen] = useState(false)
  const feed = useCorpusFeed(open, (register, offset) => searchCorpus(lemma, { register, limit: 4, offset }), lemma)

  return (
    <div className="border-t border-black/10 pt-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
        className="flex min-h-[44px] w-full items-center justify-between text-sm font-semibold text-[var(--accent-terracotta)]">
        <span>{open ? 'Hide examples' : 'Examples'}</span>
      </button>
      {open && (
        <div className="pt-1">
          <CorpusExamples {...feed} onRegisterChange={feed.setRegister} onRetry={feed.retry}
            onLoadMore={feed.loadMore} onLookup={onSelect} wordId={wordId} />
        </div>
      )}
    </div>
  )
}

function Result({ query, userId, select, onWordChanged, onAddToDeck, onClose }: {
  query: string
  userId?: number
  select: (query: string) => void
  onWordChanged?: () => void
  onAddToDeck: (word: { id: number; lemma: string }) => void
  onClose: () => void
}) {
  const inRouter = useInRouterContext()
  const load = useCallback(async () => {
    try {
      return await lookupWord(query)
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null
      throw error
    }
  }, [query])
  const { data, failed, retry } = useLoad(load)
  const [favOverride, setFavOverride] = useState<boolean | null>(null)
  const [favBusy, setFavBusy] = useState(false)
  const [favError, setFavError] = useState(false)
  if (failed) return <p role="alert" className="text-[var(--accent-danger)]">Lookup failed <button type="button" className="underline" onClick={retry}>Retry</button></p>
  if (data === undefined) return <p role="status">Looking up</p>
  if (!data) return <p role="status">Word not found</p>

  const curatedWordId = data.in_words && data.word_id != null ? data.word_id : null
  const isFavorite = favOverride ?? data.is_favorite ?? (userId !== undefined && curatedWordId !== null
    ? getCachedProgress(userId, curatedWordId)?.is_favorite
    : undefined) ?? false

  async function toggleFavorite() {
    if (curatedWordId === null || favBusy) return
    setFavBusy(true)
    setFavError(false)
    try {
      const result = await updateWordFlags(curatedWordId, { is_favorite: !isFavorite })
      recordStudyMutation({
        word_id: result.word_id ?? curatedWordId,
        status: result.status,
        is_favorite: result.is_favorite,
        sync_seq: result.sync_seq,
      })
      setFavOverride(result.is_favorite)
      onWordChanged?.()
    } catch {
      setFavError(true)
    } finally {
      setFavBusy(false)
    }
  }

  return (
    <div className="space-y-3 overflow-y-auto overscroll-contain wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <h3 lang="nl" className="text-2xl font-bold">{data.lemma}</h3>
        {data.article && <ArticlePill article={data.article} />}
        {data.ipa && <span className="text-sm text-[var(--ink-muted)]">{data.ipa}</span>}
        <Pronunciation result={data} />
      </div>
      {curatedWordId !== null && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" aria-pressed={isFavorite} disabled={favBusy} onClick={() => void toggleFavorite()}
            className={'inline-flex min-h-[44px] items-center gap-1.5 rounded-pill border px-3.5 text-sm font-medium disabled:opacity-60 ' +
              (isFavorite
                ? 'border-[var(--accent-amber)]/30 bg-[var(--accent-amber)]/10 text-[var(--accent-amber)] [&_svg]:fill-[var(--accent-amber-bar)]'
                : 'border-black/10 bg-white/75 text-[var(--ink)]')}>
            <Icon name="star" size={16} />
            <span>{isFavorite ? 'Favorited' : 'Favorite'}</span>
          </button>
          <button type="button" onClick={() => onAddToDeck({ id: curatedWordId, lemma: data.lemma })}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-pill border border-black/10 bg-white/75 px-3.5 text-sm font-medium text-[var(--ink)]">
            <Icon name="plus" size={16} />
            <span>Add to deck</span>
          </button>
        </div>
      )}
      {favError && <p role="alert" className="text-sm text-[var(--accent-danger)]">Could not update word.</p>}
      {data.in_words && data.senses && <Senses senses={data.senses} />}
      {data.entries?.map((entry, i) => <div key={i} lang="en">
        <p className="text-sm font-semibold text-[var(--ink-muted)]">{entry.pos} {entry.article} {entry.ipa}</p>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-relaxed">{entry.senses.map((sense, j) => <li key={j}>{sense}</li>)}</ul>
      </div>)}
      {!!data.alternatives?.length && <div className="border-t border-black/10 pt-3">
        <p className="text-sm text-[var(--ink-muted)]">Related</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {data.alternatives.map(lemma => <button type="button" key={lemma} lang="nl"
            className="min-h-[36px] min-w-0 rounded-pill border border-black/10 bg-white/75 px-3 py-1 text-sm font-medium"
            onClick={() => select(lemma)}>{lemma}</button>)}
        </div>
      </div>}
      <LookupCorpusPanel lemma={data.lemma} wordId={data.word_id} onSelect={select} />
      {curatedWordId !== null && inRouter && (
        <LookupPracticeActions
          wordId={curatedWordId}
          isVerb={data.pos === 'verb' || Boolean(data.poses?.includes('verb'))}
          onClose={onClose}
        />
      )}
    </div>
  )
}

function LookupPracticeActions({ wordId, isVerb, onClose }: {
  wordId: number
  isVerb: boolean
  onClose: () => void
}) {
  const navigate = useNavigate()
  function go(to: string) {
    audioPlayer.unlock()
    onClose()
    navigate(to)
  }
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-black/10 pt-3">
      {isVerb && (
        <button type="button" onClick={() => go(`/practice/verbs?word_id=${wordId}&from=library`)}
          className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-md border border-black/10 bg-white/75 px-3 text-sm font-semibold text-[var(--ink)]">
          <Icon name="verb" size={16} />
          <span>Drill forms</span>
        </button>
      )}
      <button type="button" onClick={() => go(`/practice/cloze?word_id=${wordId}&from=library`)}
        className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-md border border-black/10 bg-white/75 px-3 text-sm font-semibold text-[var(--ink)]">
        <Icon name="quote" size={16} />
        <span>Cloze</span>
      </button>
    </div>
  )
}

function Pronunciation({ result }: { result: LookupResult }) {
  const [url, setUrl] = useState(result.audio_url)
  const [status, setStatus] = useState<'ready' | 'loading' | 'missing'>('ready')
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      audioPlayer.stop()
    }
  }, [])

  async function play() {
    audioPlayer.unlock()
    if (url) return audioPlayer.play(url)
    setStatus('loading')
    try {
      const audio = await lookupAudio(result.lemma)
      if (!active.current) return
      if (audio.available && audio.audio_url) {
        setUrl(audio.audio_url)
        setStatus('ready')
        return audioPlayer.play(audio.audio_url)
      }
      setStatus('missing')
    } catch {
      if (active.current) setStatus('missing')
    }
  }

  return status === 'missing' ? <span role="status">No audio available</span> :
    <>
      <button type="button" aria-label={'Play ' + result.lemma} disabled={status === 'loading'} className="grid place-items-center disabled:opacity-50"
        onClick={play}><Icon name="sound" /></button>
      <AudioStatus url={url} />
    </>
}
