import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { getCapture, getCaptureCapabilities, listCaptures } from '../api/client'
import { formatCaptureCategory } from '../session/captureMedia'
import type { CaptureCategory, CaptureDetail, CaptureSummary } from '../types/api'
import { AuthorizedImage } from './AuthorizedImage'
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
  userId?: number
  page: number
  newFile: File | null
  onClearNewFile: () => void
  onPickPhoto: () => void
  changePage: (value: number) => void
}) {
  const [category, setCategory] = useState<CaptureCategory | 'all'>('all')
  const [queryInput, setQueryInput] = useState('')
  const [activeQuery, setActiveQuery] = useState('')
  const [selected, setSelected] = useState<CaptureDetail | null>(null)
  const [openError, setOpenError] = useState(false)

  const loadList = useCallback(() => listCaptures({
    category: category === 'all' ? undefined : category,
    q: activeQuery || undefined,
    page,
    limit,
  }), [category, activeQuery, page])
  const { data, failed, retry, refresh, setData } = useLoad(loadList)
  const caps = useLoad(getCaptureCapabilities)

  useEffect(() => {
    if (!data || data.items.length > 0 || page <= 1) return
    const lastPage = Math.max(1, Math.ceil(data.total / limit))
    if (page > lastPage) changePage(lastPage)
  }, [data, page, changePage])

  async function openCapture(item: CaptureSummary) {
    setOpenError(false)
    try {
      setSelected(await getCapture(item.id))
    } catch {
      setOpenError(true)
    }
  }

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

  function handleCreated(detail: CaptureDetail) {
    onClearNewFile()
    setSelected(detail)
    refresh()
    caps.refresh()
  }

  function handleUpdated(detail: CaptureDetail) {
    const becameEnhanced = detail.enhanced && !selected?.enhanced
    const categoryMismatch = category !== 'all' && detail.category !== category
    const searchChanged = activeQuery !== '' && (
      detail.extracted_text !== selected?.extracted_text ||
      detail.context !== selected?.context ||
      detail.enhanced !== selected?.enhanced
    )
    setSelected(detail)
    if (categoryMismatch) {
      if (data && data.items.length === 1 && page > 1) changePage(page - 1)
      else refresh()
    } else if (searchChanged) {
      refresh()
    } else {
      setData(current => current ? {
        ...current,
        items: current.items.map(item => item.id === detail.id ? {
          ...item,
          category: detail.category,
          excerpt: detail.extracted_text.slice(0, 160),
          enhanced: detail.enhanced,
          word_count: detail.words.length,
          added_count: detail.words.filter(w => w.added_deck_id !== null).length,
        } : item),
      } : current)
    }
    if (becameEnhanced) caps.refresh()
  }

  function handleDeleted(_id: number) {
    setSelected(null)
    if (!data) return
    if (data.items.length === 1 && page > 1) changePage(page - 1)
    else refresh()
  }

  return (
    <>
      <form onSubmit={submitSearch} className="paper-card flex items-center gap-2 rounded-md p-2">
        <input type="search" aria-label="Search captures" placeholder="Search captures"
          value={queryInput} onChange={event => setQueryInput(event.target.value)}
          className="min-w-0 flex-1 rounded-sm bg-transparent px-2 py-2 text-base text-[var(--ink)] placeholder:text-[var(--ink-soft)]" />
        {(queryInput || activeQuery) && (
          <button type="button" onClick={clearSearch} className="min-h-[44px] px-2 text-sm font-medium text-[var(--ink-muted)]">
            Clear
          </button>
        )}
        <button type="submit" aria-label="Search"
          className="grid min-h-[44px] min-w-[44px] place-items-center rounded-sm bg-[var(--action-primary)] text-white">
          <Icon name="search" size={18} />
        </button>
      </form>

      <div role="group" aria-label="Capture categories" className="flex gap-1.5 overflow-x-auto pb-0.5">
        {categories.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={category === key} onClick={() => chooseCategory(key)}
            className={'min-h-[44px] shrink-0 whitespace-nowrap rounded-pill px-3.5 text-sm font-medium transition-colors ' +
              (category === key
                ? 'bg-[var(--action-primary)] text-white'
                : 'border border-black/10 bg-white text-[var(--ink-muted)]')}>
            {label}
          </button>
        ))}
      </div>

      {openError && <p role="alert" className="text-sm text-[var(--accent-danger)]">Could not open capture. Try again.</p>}

      {!data ? (
        <LoadState failed={failed} retry={retry} />
      ) : (
        <>
          {!data.items.length ? (
            <section className="paper-card flex flex-col items-center gap-3 rounded-md p-8 text-center">
              <p className="text-sm text-[var(--ink-muted)]">
                {activeQuery || category !== 'all' ? 'No matching captures' : 'No captures yet'}
              </p>
              {!activeQuery && category === 'all' && page <= 1 && (
                <button type="button" onClick={onPickPhoto}
                  className="rounded-md bg-[var(--action-primary)] px-4 text-sm font-semibold text-white">
                  Add photo
                </button>
              )}
            </section>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {data.items.map(item => (
                <button key={item.id} type="button" onClick={() => void openCapture(item)}
                  className="paper-card flex min-w-0 flex-col overflow-hidden rounded-md text-left">
                  <AuthorizedImage src={item.image_url} alt={item.excerpt || formatCaptureCategory(item.category)}
                    className="aspect-[4/3] w-full object-cover" />
                  <div className="flex w-full min-w-0 flex-col gap-1.5 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate rounded-pill bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-semibold text-[var(--ink-muted)]">
                        {formatCaptureCategory(item.category)}
                      </span>
                      <span className="shrink-0 text-xs text-[var(--ink-soft)] tabular-nums">
                        {item.word_count} {item.word_count === 1 ? 'word' : 'words'}
                      </span>
                    </div>
                    <p lang="nl" className="truncate text-sm font-semibold text-[var(--ink)]">
                      {item.excerpt || 'Untitled'}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
          {(data.total > limit || page > 1) && (
            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] py-2 text-sm">
              <button type="button" disabled={page <= 1} className="px-2 font-medium disabled:opacity-40"
                onClick={() => changePage(page - 1)}>Previous</button>
              <span className="text-[var(--ink-muted)] tabular-nums">{page} / {Math.max(1, Math.ceil(data.total / limit))}</span>
              <button type="button" disabled={page * limit >= data.total} className="px-2 font-medium disabled:opacity-40"
                onClick={() => changePage(page + 1)}>Next</button>
            </div>
          )}
        </>
      )}

      {newFile && (
        <NewCaptureSheet file={newFile} capabilities={caps.data ?? null}
          onCreated={handleCreated} onClose={onClearNewFile} />
      )}
      {selected && (
        <CaptureDetailSheet capture={selected} capabilities={caps.data ?? null} userId={userId}
          onUpdated={handleUpdated} onDeleted={handleDeleted} onClose={() => setSelected(null)} />
      )}
    </>
  )
}
