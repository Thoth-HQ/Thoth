import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { getWordCaptures } from '../api/client'
import { formatCaptureCategory } from '../session/captureMedia'
import type { Word } from '../types/api'
import { AuthorizedImage } from './AuthorizedImage'
import { Icon } from './Icons'
import { LoadState, useLoad } from './LoadState'

type Props = {
  word: Pick<Word, 'id' | 'lemma'>
  onClose: () => void
}

function highlightSentence(sentence: string, surfaceForm: string): ReactNode {
  const token = surfaceForm.trim()
  if (!token || token.length < 2) return sentence
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = sentence.split(new RegExp(`(${escaped})`, 'gi'))
  return parts.map((part, index) => (
    part.toLowerCase() === token.toLowerCase()
      ? <strong key={index} className="font-semibold text-[var(--accent-terracotta)]">{part}</strong>
      : part
  ))
}

export function WordPhotoSheet({ word, onClose }: Props) {
  return <Dialog key={word.id} word={word} onClose={onClose} />
}

function Dialog({ word, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const title = useId()
  const closed = useRef(false)
  const load = useCallback(() => getWordCaptures(word.id), [word.id])
  const { data, failed, retry } = useLoad(load)
  const [index, setIndex] = useState(0)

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

  const items = data?.items ?? []
  const current = items[Math.min(index, Math.max(0, items.length - 1))]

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
      <section className="frost frost-strong absolute inset-x-0 bottom-0 z-10 mx-auto flex max-h-[82dvh] max-w-2xl flex-col gap-3 rounded-t-lg p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
        <div aria-hidden="true" className="mx-auto h-1 w-10 shrink-0 rounded-pill bg-black/15" />
        <header className="flex items-center justify-between gap-3">
          <h2 id={title} className="text-lg font-semibold text-[var(--ink-muted)]">Photo context</h2>
          <button type="button" aria-label="Close" onClick={close} className="grid place-items-center text-[var(--ink-muted)]">
            <Icon name="close" />
          </button>
        </header>
        {!data ? (
          <LoadState failed={failed} retry={retry} />
        ) : !current ? (
          <p className="py-8 text-center text-sm text-[var(--ink-muted)]">No saved photos for this word</p>
        ) : (
          <div className="flex flex-col gap-3 overflow-y-auto overscroll-contain">
            <div className="overflow-hidden rounded-md bg-[var(--surface-muted)]">
              <AuthorizedImage src={current.image_url} alt={current.surface_form || word.lemma}
                className="max-h-72 w-full object-cover" />
            </div>
            <div className="flex items-center justify-between gap-3">
              <p lang="nl" className="min-w-0 flex-1 text-base font-medium wrap-anywhere">
                {current.context_sentence
                  ? highlightSentence(current.context_sentence, current.surface_form)
                  : current.surface_form || word.lemma}
              </p>
              <span className="shrink-0 rounded-pill bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-muted)]">
                {formatCaptureCategory(current.category)}
              </span>
            </div>
            {items.length > 1 && (
              <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-sm">
                <button type="button" disabled={index <= 0} onClick={() => setIndex(i => Math.max(0, i - 1))}
                  className="px-2 font-medium disabled:opacity-40">
                  Previous
                </button>
                <span className="text-[var(--ink-muted)] tabular-nums">{index + 1} / {items.length}</span>
                <button type="button" disabled={index + 1 >= items.length} onClick={() => setIndex(i => Math.min(items.length - 1, i + 1))}
                  className="px-2 font-medium disabled:opacity-40">
                  Next
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </dialog>
  )
}
