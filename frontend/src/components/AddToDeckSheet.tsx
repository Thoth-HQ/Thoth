import { useT, writeError } from '../i18n/messages'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { addDeckWord, getDecks } from '../api/client'
import { invalidateStudyCache } from '../session/cache'
import { evictPrivateDeckPack } from '../session/packStore'
import type { Word } from '../types/api'
import { Icon } from './Icons'
import { LoadState, useLoad } from './LoadState'

type Props = {
  word: Pick<Word, 'id' | 'lemma'>
  userId?: number
  onClose: () => void
}

export function AddToDeckSheet({ word, userId, onClose }: Props) {
  return <Dialog key={word.id} word={word} userId={userId} onClose={onClose} />
}

function Dialog({ word, userId, onClose }: Props) {
  const t = useT()
  const ref = useRef<HTMLDialogElement>(null)
  const title = useId()
  const closed = useRef(false)
  const { data, failed, retry } = useLoad(getDecks)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [addedIds, setAddedIds] = useState<number[]>([])
  const [error, setError] = useState('')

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
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [close])

  const customDecks = data?.decks.filter(deck => deck.is_public === false) ?? []

  async function add(deckId: number) {
    if (busyId !== null) return
    setBusyId(deckId)
    setError('')
    try {
      await addDeckWord(deckId, word.id)
      if (userId !== undefined) await evictPrivateDeckPack(userId, deckId)
      invalidateStudyCache()
      setAddedIds(current => current.includes(deckId) ? current : [...current, deckId])
    } catch (reason) {
      setError(writeError(reason, t('Could not add word. Try again.')))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <dialog role="dialog" aria-modal="true" aria-labelledby={title} ref={ref}
      onCancel={event => {
        event.preventDefault()
        close()
      }}
      onClick={event => {
        if (event.target === event.currentTarget) close()
      }}
      className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none bg-transparent text-[var(--ink)] backdrop:bg-black/25">
      <section className="frost frost-strong absolute inset-x-0 bottom-0 z-10 mx-auto flex max-h-[72dvh] max-w-2xl flex-col gap-3 rounded-t-lg p-5 pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <div aria-hidden="true" className="mx-auto h-1 w-10 shrink-0 rounded-pill bg-black/15" />
        <header className="flex items-center justify-between gap-3">
          <h2 id={title} className="wrap-anywhere text-[var(--ink-muted)]">
            {t('Add')} <strong lang="nl" className="font-semibold text-[var(--ink)]">{word.lemma}</strong> {t('to deck')}
          </h2>
          <button type="button" aria-label={t('Close')} onClick={close} className="grid place-items-center">
            <Icon name="close" />
          </button>
        </header>
        {error && <p role="alert" className="text-sm text-[var(--accent-danger)]">{error}</p>}
        {addedIds.length > 0 && <p role="status" className="text-sm font-medium text-[var(--accent-teal-ink)]">{t('Added')}</p>}
        {!data ? (
          <LoadState failed={failed} retry={retry} />
        ) : !customDecks.length ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <p className="text-sm text-[var(--ink-muted)]">{t('No custom decks yet')}</p>
            <Link to="/library?view=decks" onClick={close}
              className="inline-flex items-center rounded-pill bg-[var(--surface-terracotta-soft)] px-4 text-sm font-semibold text-[var(--accent-terracotta)]">
              {t('Create in Library')}
            </Link>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--border-subtle)] overflow-y-auto overscroll-contain">
            {customDecks.map(deck => {
              const added = addedIds.includes(deck.id)
              return (
                <li key={deck.id}>
                  <button type="button" disabled={busyId !== null}
                    className="flex min-h-[44px] w-full items-center justify-between gap-3 py-3 text-left disabled:opacity-60"
                    onClick={() => void add(deck.id)}>
                    <span className="min-w-0 font-medium wrap-anywhere">{deck.name}</span>
                    <span className={'shrink-0 text-sm tabular-nums ' +
                      (added ? 'font-semibold text-[var(--accent-teal-ink)]' : 'text-[var(--ink-muted)]')}>
                      {added ? t('Added') : t('{0} words', deck.total_words)}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </dialog>
  )
}
