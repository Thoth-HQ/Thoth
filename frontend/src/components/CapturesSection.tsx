import { useT, localizeLabel } from '../i18n/messages'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { getCaptureCapabilities } from '../api/client'
import { formatCaptureCategory } from '../session/captureMedia'
import type { CaptureCategory } from '../types/api'
import { CaptureImage } from './CaptureImage'
import { listCaptures, pruneExpiredCaptures, type LocalCapture } from '../session/captureStore'
import { CaptureDetailSheet, NewCaptureSheet } from './CaptureSheet'
import { Icon } from './Icons'
import { LoadState, useLoad } from './LoadState'

const categories: readonly [CaptureCategory | 'all', string][] = [
  ['all', 'All'],
  ['packaging', 'Packaging'],
  ['street_sign', 'Street sign'],
  ['menu', 'Menu'],
  ['document', 'Document'],
  ['other', 'Other'],
]

const limit = 20

export function CapturesSection({
  userId, page, newFile, onClearNewFile, onPickPhoto, changePage,
}: {
  userId: number
  page: number
  newFile: File | null
  onClearNewFile: () => void
  onPickPhoto: () => void
  changePage: (value: number) => void
}) {
  const t = useT()
  const [category, setCategory] = useState<CaptureCategory | 'all'>('all')
  const [queryInput, setQueryInput] = useState('')
  const [activeQuery, setActiveQuery] = useState('')
  const [selected, setSelected] = useState<LocalCapture | null>(null)
  const loadList = useCallback(async () => {
    await pruneExpiredCaptures()
    const search = activeQuery.toLowerCase()
    const rows = (await listCaptures(userId)).filter(item =>
      (category === 'all' || category === item.category) &&
      [item.extracted_text, item.context, ...item.words.map(w => w.lemma)].some(value => value.toLowerCase().includes(search)))
    return { items: rows.slice((page - 1) * limit, page * limit), total: rows.length }
  }, [userId, category, activeQuery, page])
  const { data, failed, retry, refresh, setData } = useLoad(loadList)
  const caps = useLoad(getCaptureCapabilities)

  useEffect(() => {
    if (!data || data.items.length > 0 || page <= 1) return
    const lastPage = Math.max(1, Math.ceil(data.total / limit))
    if (page > lastPage) changePage(lastPage)
  }, [data, page, changePage])

  useEffect(() => {
    const visible = selected ? [...(data?.items ?? []), selected] : data?.items
    if (!visible?.length) return
    const expires = Math.min(...visible.map(item => item.expiresAt))
    const maxDelay = 2_147_483_647
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      const remaining = expires - Date.now()
      if (remaining > maxDelay) {
        timer = setTimeout(schedule, maxDelay)
        return
      }
      timer = setTimeout(() => {
        if (selected && selected.expiresAt <= Date.now()) setSelected(null)
        setData(current => current && { ...current, items: current.items.filter(item => item.expiresAt > Date.now()) })
        refresh()
      }, Math.max(0, remaining))
    }
    schedule()
    return () => clearTimeout(timer)
  }, [data, selected, refresh, setData])

  function submitSearch(event: FormEvent) {
    event.preventDefault()
    const trimmed = queryInput.trim()
    setQueryInput(trimmed)
    setActiveQuery(trimmed)
    if (page !== 1) changePage(1)
  }

  function clearSearch() {
    setQueryInput('')
    setActiveQuery('')
    if (page !== 1) changePage(1)
  }

  function chooseCategory(next: CaptureCategory | 'all') {
    setCategory(next)
    if (page !== 1) changePage(1)
  }

  function handleCreated(detail: LocalCapture) {
    onClearNewFile()
    setSelected(detail)
    refresh()
    caps.refresh()
  }

  function handleUpdated(detail: LocalCapture) {
    setSelected(detail)
    refresh()
    if (detail.enhanced && !selected?.enhanced) caps.refresh()
  }

  function handleDeleted() {
    setSelected(null)
    if (!data) return
    if (data.items.length === 1 && page > 1) changePage(page - 1)
    else refresh()
  }

  return (
    <>
      <form onSubmit={submitSearch} className="paper-card flex items-center gap-2 rounded-md p-2">
        <input type="search" aria-label={t('Search captures')} placeholder={t('Search captures')}
          value={queryInput} onChange={event => setQueryInput(event.target.value)}
          className="min-w-0 flex-1 rounded-sm bg-transparent px-2 py-2 text-base text-[var(--ink)] placeholder:text-[var(--ink-soft)]" />
        {(queryInput || activeQuery) && (
          <button type="button" onClick={clearSearch} className="min-h-[44px] px-2 text-sm font-medium text-[var(--ink-muted)]">
            {t('Clear')}
          </button>
        )}
        <button type="submit" aria-label={t('Search')}
          className="grid min-h-[44px] min-w-[44px] place-items-center rounded-sm bg-[var(--action-primary)] text-white">
          <Icon name="search" size={18} />
        </button>
      </form>

      <div role="group" aria-label={t('Capture categories')} className="flex gap-1.5 overflow-x-auto pb-0.5">
        {categories.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={category === key} onClick={() => chooseCategory(key)}
            className={'min-h-[44px] shrink-0 whitespace-nowrap rounded-pill px-3.5 text-sm font-medium transition-colors ' +
              (category === key
                ? 'bg-[var(--action-primary)] text-white'
                : 'border border-black/10 bg-white text-[var(--ink-muted)]')}>
            {localizeLabel(label)}
          </button>
        ))}
      </div>

      {!data ? (
        <LoadState failed={failed} retry={retry} />
      ) : (
        <>
          {!data.items.length ? (
            <section className="paper-card flex flex-col items-center gap-3 rounded-md p-8 text-center">
              <p className="text-sm text-[var(--ink-muted)]">
                {activeQuery || category !== 'all' ? t('No matching captures') : t('No captures yet')}
              </p>
              {!activeQuery && category === 'all' && page <= 1 && (
                <button type="button" onClick={onPickPhoto}
                  className="rounded-md bg-[var(--action-primary)] px-4 text-sm font-semibold text-white">
                  {t('Add photo')}
                </button>
              )}
            </section>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {data.items.map(item => (
                <button key={item.id} type="button" onClick={() => item.expiresAt > Date.now() ? setSelected(item) : refresh()}
                  className="paper-card flex min-w-0 flex-col overflow-hidden rounded-md text-left">
                  <CaptureImage blob={item.imageBlob} alt={item.extracted_text.slice(0, 160) || formatCaptureCategory(item.category)}
                    className="aspect-[4/3] w-full object-cover" />
                  <div className="flex w-full min-w-0 flex-col gap-1.5 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate rounded-pill bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-semibold text-[var(--ink-muted)]">
                        {formatCaptureCategory(item.category)}
                      </span>
                      <span className="shrink-0 text-xs text-[var(--ink-soft)] tabular-nums">
                        {item.words.length} {item.words.length === 1 ? t('Word').toLowerCase() : t('words')}
                      </span>
                    </div>
                    <p lang="nl" className="truncate text-sm font-semibold text-[var(--ink)]">
                      {item.extracted_text.slice(0, 160) || t('Untitled')}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
          {(data.total > limit || page > 1) && (
            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] py-2 text-sm">
              <button type="button" disabled={page <= 1} className="px-2 font-medium disabled:opacity-40"
                onClick={() => changePage(page - 1)}>{t('Previous')}</button>
              <span className="text-[var(--ink-muted)] tabular-nums">{page} / {Math.max(1, Math.ceil(data.total / limit))}</span>
              <button type="button" disabled={page * limit >= data.total} className="px-2 font-medium disabled:opacity-40"
                onClick={() => changePage(page + 1)}>{t('Next')}</button>
            </div>
          )}
        </>
      )}

      {newFile && (
        <NewCaptureSheet userId={userId} file={newFile} capabilities={caps.data ?? null}
          onCreated={handleCreated} onClose={onClearNewFile} />
      )}
      {selected && (
        <CaptureDetailSheet capture={selected} capabilities={caps.data ?? null} userId={userId}
          onUpdated={handleUpdated} onDeleted={handleDeleted} onClose={() => setSelected(null)} />
      )}
    </>
  )
}
