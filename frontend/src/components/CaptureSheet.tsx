import { getPreferences } from '../session/preferences'
import { useT, translate, localizeLabel, gloss } from '../i18n/messages'
import { useIsDemo } from '../session/demoMode'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ApiError, addDeckWord, createDeck, enhanceCaptureImage, getDecks,
} from '../api/client'
import { deleteCapture, saveCapture, type LocalCapture } from '../session/captureStore'
import { matchText } from '../session/captureMatch'
import { invalidateStudyCache } from '../session/cache'
import {
  compressCaptureImage, formatCaptureCategory, runLocalDutchOcr, selectDefaultCaptureWordIds,
} from '../session/captureMedia'
import { evictPrivateDeckPack } from '../session/packStore'
import type { CaptureCapabilities, CaptureCategory, CaptureAnalysis } from '../types/api'
import { CaptureImage } from './CaptureImage'
import { Icon } from './Icons'
import { useLoad } from './LoadState'
import { LookupSheet } from './LookupSheet'
import { ArticlePill } from './WordDetail'

const allCategories: readonly CaptureCategory[] = ['packaging', 'street_sign', 'menu', 'document', 'other']

function formatShortDate(iso: string) {
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return ''
  return new Date(ts).toLocaleDateString(getPreferences().language === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' })
}

function captureErrorMessage(error: unknown, fallback: string) {
  if (error instanceof ApiError) {
    if (error.status === 403) return translate('Unavailable in demo mode')
    if (error.status === 413) return translate('Photo is too large')
    if (error.status === 429) return translate('Daily limit reached')
    if (error.status === 503) return translate('Enhance unavailable right now')
  }
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return translate('Storage full. Delete old captures to save more.')
  }
  if (error instanceof Error && error.message === 'Storage unavailable') {
    return translate('Storage unavailable on this device')
  }
  return fallback
}

type NewProps = {
  userId: number
  file: File
  capabilities: CaptureCapabilities | null
  onCreated: (detail: LocalCapture) => void
  onClose: () => void
}

export function NewCaptureSheet({ userId, file, capabilities, onCreated, onClose }: NewProps) {
  return <NewDialog key={file.name + ':' + file.size + ':' + file.lastModified}
    userId={userId} file={file} capabilities={capabilities} onCreated={onCreated} onClose={onClose} />
}

function NewDialog({ userId, file, capabilities, onCreated, onClose }: NewProps) {
  const t = useT()
  const isDemo = useIsDemo()
  const ref = useRef<HTMLDialogElement>(null)
  const title = useId()
  const closed = useRef(false)
  const dirtyText = useRef(false)
  const [compressed, setCompressed] = useState<Blob | null>(null)
  const [previewUrl, setPreviewUrl] = useState('')
  const [prepError, setPrepError] = useState('')
  const [readingText, setReadingText] = useState(true)
  const [ocrFailed, setOcrFailed] = useState(false)
  const [progress, setProgress] = useState(0)
  const [text, setText] = useState('')
  const [category, setCategory] = useState<CaptureCategory>('other')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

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

  useEffect(() => {
    let active = true
    let objectUrl = ''
    const controller = new AbortController()
    void (async () => {
      try {
        const jpeg = await compressCaptureImage(file)
        if (!active) return
        objectUrl = URL.createObjectURL(jpeg)
        setCompressed(jpeg)
        setPreviewUrl(objectUrl)
        try {
          const extracted = await runLocalDutchOcr(jpeg, ratio => {
            if (active) setProgress(Math.round(ratio * 100))
          }, undefined, controller.signal)
          if (active && extracted && !dirtyText.current) setText(extracted)
        } catch (reason) {
          if (active && !(reason instanceof DOMException && reason.name === 'AbortError')) {
            setOcrFailed(true)
          }
        } finally {
          if (active) setReadingText(false)
        }
      } catch (error) {
        if (!active) return
        setPrepError(error instanceof Error ? localizeLabel(error.message) : t('Could not load image'))
        setReadingText(false)
      }
    })()
    return () => {
      active = false
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [file])

  const canEnhance = !isDemo && Boolean(capabilities?.vision_enabled && capabilities.remaining_today > 0)

  async function save(enhance: boolean) {
    if (!compressed || saving) return
    setSaving(true)
    setSaveError('')
    try {
      const analysis = enhance ? await enhanceCaptureImage(compressed) : {
        category, extracted_text: text, context: '', words: await matchText(userId, text),
      }
      const detail = await saveCapture(userId, { ...analysis, imageBlob: compressed, enhanced: enhance })
      onCreated(detail)
    } catch (error) {
      setSaveError(captureErrorMessage(error, t('Could not save capture. Try again.')))
    } finally {
      setSaving(false)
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
      <section className="absolute inset-x-0 bottom-0 z-10 mx-auto flex max-h-[92dvh] max-w-2xl flex-col rounded-t-lg border-t border-[var(--border-subtle)] bg-[var(--bg-paper)]">
        <div aria-hidden="true" className="mx-auto mt-3 h-1 w-10 shrink-0 rounded-pill bg-black/15" />
        <header className="flex items-center justify-between gap-3 px-4 py-2">
          <h2 id={title} className="text-base font-semibold">{t('New capture')}</h2>
          <button type="button" aria-label={t('Close')} onClick={close} className="grid place-items-center text-[var(--ink-muted)]">
            <Icon name="close" />
          </button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-4 pb-3">
          {prepError && <p role="alert" className="paper-card rounded-md p-3 text-sm text-[var(--accent-danger)]">{prepError}</p>}
          {previewUrl && (
            <div className="overflow-hidden rounded-md border border-[var(--border-subtle)] bg-white">
              <img src={previewUrl} alt={t('Capture preview')} className="max-h-52 w-full object-cover" />
            </div>
          )}
          <div className="flex gap-1.5 overflow-x-auto pb-0.5" role="group" aria-label={t('Category')}>
            {allCategories.map(item => (
              <button key={item} type="button" aria-pressed={category === item} onClick={() => setCategory(item)}
                className={'shrink-0 whitespace-nowrap rounded-pill px-3 text-sm font-medium transition-colors ' +
                  (category === item
                    ? 'bg-[var(--action-primary)] text-white'
                    : 'border border-black/10 bg-white text-[var(--ink-muted)]')}>
                {formatCaptureCategory(item)}
              </button>
            ))}
          </div>
          <section className="paper-card flex flex-col gap-2 rounded-md p-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={title + '-text'} className="text-xs font-semibold text-[var(--ink-muted)]">{t('Extracted text')}</label>
              {readingText ? (
                <span role="status" className="text-xs font-medium text-[var(--ink-soft)] tabular-nums">
                  {t('Reading text')} {progress > 0 ? `${progress}%` : ''}
                </span>
              ) : ocrFailed && !text.trim() ? (
                <span role="status" className="text-xs font-medium text-[var(--ink-soft)]">
                  {t('Could not read text')}
                </span>
              ) : null}
            </div>
            <textarea id={title + '-text'} aria-label={t('Extracted text')} rows={4} maxLength={4000}
              placeholder={t('Paste or edit Dutch text')} value={text} disabled={saving}
              onChange={event => {
                dirtyText.current = true
                setText(event.target.value)
              }}
              className="w-full rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-2.5 text-sm text-[var(--ink)] placeholder:text-[var(--ink-soft)] disabled:opacity-60" />
          </section>
          {saveError && <p role="alert" className="text-sm text-[var(--accent-danger)]">{saveError}</p>}
        </div>
        <footer className="flex shrink-0 items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-paper)] px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          {canEnhance && (
            <button type="button" disabled={saving || !compressed} onClick={() => void save(true)}
              className="inline-flex min-h-12 items-center justify-center rounded-md bg-[var(--surface-terracotta-soft)] px-4 text-sm font-semibold text-[var(--accent-terracotta)] disabled:opacity-50">
              <span>{t('Enhance')}</span>
            </button>
          )}
          <button type="button" disabled={saving || !compressed} onClick={() => void save(false)}
            className="min-h-12 flex-1 rounded-md bg-[var(--action-primary)] px-4 font-semibold text-white disabled:opacity-50">
            {saving ? t('Saving') : readingText && !text.trim() ? t('Save without text') : t('Save')}
          </button>
        </footer>
      </section>
    </dialog>
  )
}

type DetailProps = {
  capture: LocalCapture
  capabilities: CaptureCapabilities | null
  userId: number
  onUpdated: (detail: LocalCapture) => void
  onDeleted: (id: string) => void
  onClose: () => void
}

export function CaptureDetailSheet({ capture, capabilities, userId, onUpdated, onDeleted, onClose }: DetailProps) {
  return <DetailDialog key={capture.id} capture={capture} capabilities={capabilities} userId={userId}
    onUpdated={onUpdated} onDeleted={onDeleted} onClose={onClose} />
}

function DetailDialog({ capture, capabilities, userId, onUpdated, onDeleted, onClose }: DetailProps) {
  const t = useT()
  const isDemo = useIsDemo()
  const ref = useRef<HTMLDialogElement>(null)
  const title = useId()
  const closed = useRef(false)
  const decks = useLoad(getDecks)

  const seed = useMemo(() => (
    `${capture.id}:${capture.updatedAt}:${capture.words.map(w => `${w.word_id ?? w.lemma}:${w.added_deck_id ?? ''}`).join(',')}`
  ), [capture])

  const [lastSeed, setLastSeed] = useState(seed)
  const [selectedIds, setSelectedIds] = useState<number[]>(() => selectDefaultCaptureWordIds(capture.words))
  if (lastSeed !== seed) {
    setLastSeed(seed)
    setSelectedIds(selectDefaultCaptureWordIds(capture.words))
  }

  const [lookupToken, setLookupToken] = useState('')
  const [showPhoto, setShowPhoto] = useState(false)
  const [editingText, setEditingText] = useState(false)
  const [draftText, setDraftText] = useState(capture.extracted_text)
  const [targetDeckId, setTargetDeckId] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')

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
      if (lookupToken) return
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [close, lookupToken])

  const customDecks = useMemo(
    () => (decks.data?.decks ?? []).filter(d => d.is_public === false && d.slug !== `user-${userId}-captured` && d.name !== 'Captured'),
    [decks.data, userId],
  )
  const canEnhance = !isDemo && !capture.enhanced && Boolean(capabilities?.vision_enabled && capabilities.remaining_today > 0)
  const dateLabel = formatShortDate(new Date(capture.createdAt).toISOString())
  const newCount = capture.words.filter(w => w.in_words && w.status === 'new' && w.added_deck_id === null).length

  function toggleWord(wordId: number) {
    setSelectedIds(current => current.includes(wordId) ? current.filter(id => id !== wordId) : [...current, wordId])
  }

  function update(patch: Partial<CaptureAnalysis> & { enhanced?: boolean }) {
    const words = patch.words?.map(word => ({
      ...word, added_deck_id: word.added_deck_id ?? capture.words.find(old => old.lemma === word.lemma)?.added_deck_id ?? null,
    })) ?? capture.words
    return saveCapture(userId, { ...capture, ...patch, words }, capture)
  }

  async function changeCategory(nextCategory: CaptureCategory) {
    if (busy || nextCategory === capture.category) return
    setBusy(true)
    setError('')
    try {
      const updated = await update({ category: nextCategory })
      onUpdated(updated)
    } catch {
      setError(t('Could not update capture. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  async function saveText() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const updated = await update({ extracted_text: draftText, words: await matchText(userId, draftText) })
      setEditingText(false)
      onUpdated(updated)
    } catch {
      setError(t('Could not update text. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  async function enhance() {
    if (busy) return
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const updated = await update({ ...await enhanceCaptureImage(capture.imageBlob), enhanced: true })
      setEditingText(false)
      setDraftText(updated.extracted_text)
      setShowPhoto(false)
      onUpdated(updated)
    } catch (reason) {
      setError(captureErrorMessage(reason, t('Could not enhance capture. Try again.')))
    } finally {
      setBusy(false)
    }
  }

  async function commitSelected() {
    if (busy || !selectedIds.length) return
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const privateDecks = (await getDecks()).decks.filter(deck => !deck.is_public)
      const deck = targetDeckId
        ? privateDecks.find(d => d.id === Number(targetDeckId))
        : privateDecks.find(d => d.slug === `user-${userId}-captured`) ??
          privateDecks.find(d => d.name === 'Captured') ?? await createDeck({ name: 'Captured' })
      if (!deck) throw new Error(t('Deck unavailable'))
      const addedIds = new Set<number>()
      let firstError: unknown = null
      try {
        for (const id of selectedIds) {
          try {
            await addDeckWord(deck.id, id)
            addedIds.add(id)
          } catch (reason) {
            firstError = reason
            break
          }
        }
      } finally {
        if (addedIds.size > 0) {
          invalidateStudyCache()
          await evictPrivateDeckPack(userId, deck.id)
        }
      }
      if (addedIds.size > 0) {
        onUpdated(await update({ words: capture.words.map(word => word.word_id && addedIds.has(word.word_id)
          ? { ...word, added_deck_id: deck.id } : word) }))
      }
      if (firstError) throw firstError
      setStatus(t('Added to {0}', deck.name))
    } catch (reason) {
      setError(captureErrorMessage(reason, t('Could not add words. Try again.')))
    } finally {
      setBusy(false)
    }
  }

  async function removeCapture() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await deleteCapture(userId, capture.id)
      onDeleted(capture.id)
    } catch {
      setError(t('Could not delete capture. Try again.'))
      setBusy(false)
    }
  }

  return (
    <>
      <dialog role="dialog" aria-modal="true" aria-labelledby={title} ref={ref}
        onCancel={event => {
          event.preventDefault()
          if (!lookupToken) close()
        }}
        onClick={event => {
          if (event.target === event.currentTarget) close()
        }}
        className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none bg-transparent text-[var(--ink)] backdrop:bg-black/25">
        <section className="absolute inset-x-0 bottom-0 z-10 mx-auto flex max-h-[92dvh] max-w-2xl flex-col rounded-t-lg border-t border-[var(--border-subtle)] bg-[var(--bg-paper)]">
          <div aria-hidden="true" className="mx-auto mt-3 h-1 w-10 shrink-0 rounded-pill bg-black/15" />
          <header className="flex items-center justify-between gap-2 px-4 py-2">
            <button type="button" aria-label={t('Close')} onClick={close} className="grid place-items-center text-[var(--ink)]">
              <Icon name="back" size={20} />
            </button>
            <h2 id={title} className="text-base font-semibold">{t('Capture')}</h2>
            <div className="flex items-center gap-1.5">
              {capture.enhanced ? (
                <span className="inline-flex min-h-[32px] items-center rounded-pill bg-[var(--surface-teal-soft)] px-3 text-xs font-semibold text-[var(--accent-teal-ink)]">
                  {t('Enhanced')}
                </span>
              ) : canEnhance ? (
                <button type="button" disabled={busy} onClick={() => void enhance()}
                  className="inline-flex min-h-[36px] items-center justify-center rounded-pill bg-[var(--surface-terracotta-soft)] px-3 text-xs font-semibold text-[var(--accent-terracotta)] disabled:opacity-50">
                  <span>{t('Enhance')}</span>
                </button>
              ) : null}
              {!confirmDelete && (
                <button type="button" aria-label={t('Delete capture')} disabled={busy} onClick={() => setConfirmDelete(true)}
                  className="grid place-items-center text-[var(--ink-muted)] disabled:opacity-50">
                  <Icon name="trash" size={18} />
                </button>
              )}
            </div>
          </header>

          {confirmDelete && (
            <div className="mx-4 mb-2 flex items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-white px-3 py-2 text-sm">
              <span className="font-medium text-[var(--ink)]">{t('Delete capture?')}</span>
              <div className="flex items-center gap-2">
                <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)}
                  className="px-2 text-sm font-medium text-[var(--ink-muted)]">{t('Cancel')}</button>
                <button type="button" disabled={busy} onClick={() => void removeCapture()}
                  className="rounded-pill bg-[var(--accent-danger)] px-3 text-sm font-semibold text-white">{t('Delete')}</button>
              </div>
            </div>
          )}

          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-4 pb-3">
            {capture.enhanced && !showPhoto ? (
              <section className="paper-card flex items-center gap-3 rounded-md p-2.5">
                <CaptureImage blob={capture.imageBlob} alt={capture.extracted_text || t('Capture')}
                  className="h-12 w-16 shrink-0 rounded-sm object-cover" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-pill bg-[var(--surface-muted)] px-2.5 py-0.5 text-xs font-semibold text-[var(--ink-muted)]">
                      {formatCaptureCategory(capture.category)}
                    </span>
                    {dateLabel && <span className="text-xs text-[var(--ink-soft)]">{dateLabel}</span>}
                  </div>
                  <button type="button" onClick={() => setShowPhoto(true)}
                    className="mt-1 px-0 text-left text-sm font-semibold text-[var(--ink)]">
                    {t('View photo')}
                  </button>
                </div>
              </section>
            ) : (
              <>
                <div className="overflow-hidden rounded-md border border-[var(--border-subtle)] bg-white">
                  <CaptureImage blob={capture.imageBlob} alt={capture.extracted_text || t('Capture')}
                    className="max-h-52 w-full object-cover" />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <select aria-label={t('Category')} value={capture.category} disabled={busy}
                    onChange={event => void changeCategory(event.target.value as CaptureCategory)}
                    className="min-h-[36px] rounded-pill border border-black/10 bg-white px-3 text-xs font-semibold text-[var(--ink-muted)]">
                    {allCategories.map(item => (
                      <option key={item} value={item}>{formatCaptureCategory(item)}</option>
                    ))}
                  </select>
                  <div className="flex items-center gap-2">
                    {capture.enhanced && (
                      <button type="button" onClick={() => setShowPhoto(false)}
                        className="px-2 text-xs font-semibold text-[var(--accent-terracotta)]">{t('Hide photo')}</button>
                    )}
                    {dateLabel && <span className="text-xs text-[var(--ink-soft)]">{dateLabel}</span>}
                  </div>
                </div>
              </>
            )}

            {capture.context && (
              <section className="paper-card rounded-md p-3.5">
                <h3 className="text-xs font-semibold text-[var(--ink-muted)]">{t('Context')}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--ink)]">{capture.context}</p>
              </section>
            )}

            <section className="paper-card rounded-md p-3.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-[var(--ink-muted)]">{t('Extracted text')}</h3>
                {!editingText && (
                  <button type="button" disabled={busy} onClick={() => { setDraftText(capture.extracted_text); setEditingText(true) }}
                    className="px-2 text-xs font-semibold text-[var(--accent-terracotta)]">
                    {t('Edit')}
                  </button>
                )}
              </div>
              {editingText ? (
                <div className="mt-2 flex flex-col gap-2">
                  <textarea aria-label={t('Extracted text')} rows={4} maxLength={4000} value={draftText} disabled={busy}
                    onChange={event => setDraftText(event.target.value)}
                    className="w-full rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-2.5 text-sm text-[var(--ink)] disabled:opacity-60" />
                  <div className="flex items-center gap-2">
                    <button type="button" disabled={busy} onClick={() => void saveText()}
                      className="rounded-md bg-[var(--action-primary)] px-4 text-sm font-semibold text-white disabled:opacity-50">
                      {t('Save')}
                    </button>
                    <button type="button" disabled={busy} onClick={() => setEditingText(false)}
                      className="px-3 text-sm font-medium text-[var(--ink-muted)]">
                      {t('Cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <p lang="nl" className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-[var(--ink)] wrap-anywhere">
                  {capture.extracted_text || t('No text extracted')}
                </p>
              )}
            </section>

            <section className="paper-card rounded-md px-3.5 py-2.5">
              <div className="flex items-center justify-between gap-2 pb-1">
                <h3 className="text-xs font-semibold text-[var(--ink-muted)]">{t('Words')}</h3>
                <span className="text-xs text-[var(--ink-soft)] tabular-nums">
                  {newCount > 0 && !capture.enhanced ? t('{0} new', newCount) : t('{0} found', capture.words.length)}
                </span>
              </div>
              {!capture.words.length ? (
                <p className="py-4 text-center text-sm text-[var(--ink-muted)]">{t('No matching words yet')}</p>
              ) : (
                <ul className="divide-y divide-[var(--border-subtle)]">
                  {capture.words.map(word => {
                    const curatedId = word.in_words && word.word_id !== null ? word.word_id : null
                    const alreadyAdded = word.added_deck_id !== null
                    const checked = curatedId !== null && (alreadyAdded || selectedIds.includes(curatedId))
                    const dimmed = alreadyAdded || (curatedId !== null && word.status !== 'new')
                    const showInflection = word.surface_form && word.surface_form.toLowerCase() !== word.lemma.toLowerCase()
                    return (
                      <li key={word.lemma} className={'flex items-center gap-2 py-1 ' + (dimmed ? 'opacity-60' : '')}>
                        {isDemo ? null : curatedId !== null ? (
                          <button type="button" role="checkbox" aria-checked={checked}
                            aria-label={t('Select') + ' ' + word.lemma}
                            disabled={busy || alreadyAdded}
                            onClick={() => toggleWord(curatedId)}
                            className="grid min-h-[44px] min-w-[44px] shrink-0 place-items-center disabled:opacity-75">
                            <span className={'grid size-5 place-items-center rounded-pill border transition-colors ' +
                              (checked
                                ? 'border-[var(--accent-teal)] bg-[var(--accent-teal)] text-white'
                                : 'border-black/20 bg-white')}>
                              {checked && <Icon name="check" size={12} />}
                            </span>
                          </button>
                        ) : (
                          <span aria-hidden="true" className="grid min-h-[44px] min-w-[44px] shrink-0 place-items-center">
                            <span className="size-5 rounded-pill border border-black/15" />
                          </span>
                        )}
                        <button type="button" onClick={() => setLookupToken(word.lemma)}
                          className="min-w-0 flex-1 py-1.5 text-left wrap-anywhere">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span lang="nl" className="font-semibold text-[var(--ink)]">{word.lemma}</span>
                            {word.article && <ArticlePill article={word.article} />}
                            {word.pos && <span className="text-xs text-[var(--ink-soft)]">{localizeLabel(word.pos)}</span>}
                            {showInflection && (
                              <span className="rounded-pill bg-[var(--surface-muted)] px-2 py-0.5 text-xs text-[var(--ink-muted)]">
                                {t('from')} {word.surface_form}
                              </span>
                            )}
                            {alreadyAdded ? (
                              <span className="rounded-pill bg-[var(--surface-teal-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--accent-teal-ink)]">
                                {t('Added')}
                              </span>
                            ) : curatedId === null ? (
                              <span className="rounded-pill bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--ink-muted)]">
                                {t('Dictionary')}
                              </span>
                            ) : word.status !== 'new' ? (
                              <span className="rounded-pill bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--ink-muted)]">
                                {word.status === 'mastered' ? t('Mastered') : t('Learned')}
                              </span>
                            ) : null}
                          </span>
                          {gloss(word) && <span className="mt-0.5 block text-xs text-[var(--ink-muted)]">{gloss(word)}</span>}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>

            {error && <p role="alert" className="text-sm text-[var(--accent-danger)]">{error}</p>}
            {status && <p role="status" className="text-sm font-medium text-[var(--accent-teal-ink)]">{status}</p>}
          </div>

          {!isDemo && <footer className="flex shrink-0 items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-paper)] px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            <select aria-label={t('Target deck')} value={targetDeckId} disabled={busy}
              onChange={event => setTargetDeckId(event.target.value)}
              className="min-h-12 max-w-[44%] rounded-md border border-black/10 bg-white px-3 text-sm font-semibold text-[var(--ink)]">
              <option value="">{t('Captured')}</option>
              {customDecks.map(deck => (
                <option key={deck.id} value={String(deck.id)}>{deck.name}</option>
              ))}
            </select>
            <button type="button" disabled={busy || selectedIds.length === 0} onClick={() => void commitSelected()}
              className="min-h-12 flex-1 rounded-md bg-[var(--action-primary)] px-4 font-semibold text-white disabled:opacity-50">
              {selectedIds.length > 0
                ? t(selectedIds.length === 1 ? 'Add {0} word' : 'Add {0} words', selectedIds.length)
                : t('Select words')}
            </button>
          </footer>}
        </section>
      </dialog>
      {lookupToken && <LookupSheet token={lookupToken} userId={userId} onClose={() => setLookupToken('')} />}
    </>
  )
}
