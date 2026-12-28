import { useMemo, useRef, useState, type FormEvent } from 'react'
import {
  NEWS_CHANNELS,
  WATCH_CHANNELS,
  formatChannel,
  formatDate,
  formatDuration,
  getRecentMonths,
  t,
} from '../i18n.ts'
import type { Language, StatusFilter, StudioMediaItem, StudioMode } from '../types.ts'
import { ArrowUpRightIcon, PaperclipIcon, SearchIcon, ThothIbisIcon } from './Icons.tsx'

interface FeedRailProps {
  lang: Language
  mode: StudioMode
  isDemo: boolean
  isMobile: boolean
  items: StudioMediaItem[]
  activeId: number | null
  loading: boolean
  loadingMore: boolean
  error: string | null
  hasMore: boolean
  query: string
  statusFilter: StatusFilter
  channel: string
  month: string
  onQueryChange: (value: string) => void
  onStatusFilterChange: (value: StatusFilter) => void
  onChannelChange: (value: string) => void
  onMonthChange: (value: string) => void
  onSelectItem: (item: StudioMediaItem) => void
  onFetchUrl: (url: string) => Promise<string | null>
  onLoadMore: () => void
  onRetry: () => void
  onChangeLang?: (lang: Language) => void
}

export function FeedRail({
  lang,
  mode,
  isDemo,
  isMobile,
  items,
  activeId,
  loading,
  loadingMore,
  error,
  hasMore,
  query,
  statusFilter,
  channel,
  month,
  onQueryChange,
  onStatusFilterChange,
  onChannelChange,
  onMonthChange,
  onSelectItem,
  onFetchUrl,
  onLoadMore,
  onRetry,
  onChangeLang,
}: FeedRailProps) {
  const months = useMemo(() => getRecentMonths(12), [])
  const [urlOpen, setUrlOpen] = useState(false)
  const [urlValue, setUrlValue] = useState('')
  const [urlBusy, setUrlBusy] = useState(false)
  const [urlError, setUrlError] = useState<string | null>(null)
  const urlInputRef = useRef<HTMLInputElement>(null)

  const isWatch = mode === 'watch'
  const filterPlaceholder = isWatch ? t(lang, 'filterEpisodes') : t(lang, 'search')
  const firstSelectLabel = isWatch ? t(lang, 'channelAll') : t(lang, 'sectionAll')
  const urlPlaceholder = isWatch ? t(lang, 'youtubeUrlPlaceholder') : t(lang, 'urlPlaceholder')

  function handleToggleUrl() {
    setUrlOpen(prev => {
      const next = !prev
      if (next) {
        setUrlError(null)
        requestAnimationFrame(() => urlInputRef.current?.focus())
      }
      return next
    })
  }

  async function handleUrlSubmit(e: FormEvent) {
    e.preventDefault()
    const trimmed = urlValue.trim()
    if (!trimmed) return
    setUrlBusy(true)
    setUrlError(null)
    const err = await onFetchUrl(trimmed)
    setUrlBusy(false)
    if (err) {
      setUrlError(err)
      return
    }
    setUrlValue('')
    setUrlOpen(false)
  }

  return (
    <aside className={`feed-rail${isMobile ? ' feed-rail-mobile' : ''}`} aria-label="Library">
      {!isMobile && (
        <div className="feed-rail-header">
          <div className="feed-rail-title-wrap">
            <span className="feed-rail-title">{isWatch ? t(lang, 'watch') : t(lang, 'news')}</span>
            {items.length > 0 && <span className="feed-rail-count">{items.length}</span>}
          </div>
        </div>
      )}

      {isMobile && (
        <div className="mobile-list-header">
          <div className="mobile-list-brand">
            <ThothIbisIcon size={22} />
            <h1 className="mobile-list-title">{isWatch ? t(lang, 'watch') : t(lang, 'news')}</h1>
            {items.length > 0 && <span className="feed-rail-count">{items.length}</span>}
          </div>
          <div className="mobile-list-actions">
            {onChangeLang && (
              <button
                type="button"
                className="mobile-lang-pill"
                onClick={() => onChangeLang(lang === 'en' ? 'zh' : 'en')}
              >
                {lang === 'en' ? 'EN' : '中文'}
              </button>
            )}
            <a className="mobile-back-app" href="/" aria-label={t(lang, 'app')}>
              <span>Thoth</span>
              <ArrowUpRightIcon />
            </a>
          </div>
        </div>
      )}

      <div className="rail-controls">
        <div className="search-row">
          <div className="search-wrap">
            <SearchIcon />
            <input
              className="search-input"
              type="search"
              value={query}
              onChange={e => onQueryChange(e.target.value)}
              placeholder={filterPlaceholder}
              aria-label={filterPlaceholder}
            />
          </div>

          {!isDemo && (
            <button
              type="button"
              className={`paperclip-btn${urlOpen ? ' active' : ''}`}
              aria-label={t(lang, 'pasteUrl')}
              aria-expanded={urlOpen}
              title={t(lang, 'pasteUrl')}
              onClick={handleToggleUrl}
            >
              <PaperclipIcon size={15} />
            </button>
          )}
        </div>

        {!isDemo && urlOpen && (
          <form className="rail-url-form" onSubmit={handleUrlSubmit}>
            <input
              ref={urlInputRef}
              className="rail-url-input"
              type="url"
              value={urlValue}
              onChange={e => setUrlValue(e.target.value)}
              placeholder={urlPlaceholder}
              aria-label={t(lang, 'pasteUrl')}
            />
            {urlError && <div className="rail-url-error" role="alert">{urlError}</div>}
            <div className="rail-url-actions">
              <button
                type="button"
                className="btn-ghost-sm"
                onClick={() => {
                  setUrlOpen(false)
                  setUrlValue('')
                  setUrlError(null)
                }}
              >
                {t(lang, 'cancel')}
              </button>
              <button type="submit" className="btn-primary-sm" disabled={urlBusy || !urlValue.trim()}>
                {t(lang, 'open')}
              </button>
            </div>
          </form>
        )}

        <div className="filter-row" role="tablist">
          {(['all', 'unread', 'done'] as const).map(filter => (
            <button
              key={filter}
              type="button"
              role="tab"
              aria-selected={statusFilter === filter}
              className={`filter-pill${statusFilter === filter ? ' active' : ''}`}
              onClick={() => onStatusFilterChange(filter)}
            >
              {t(lang, filter)}
            </button>
          ))}
        </div>

        <div className="select-row">
          <select
            className="rail-select"
            value={channel}
            onChange={e => onChannelChange(e.target.value)}
            aria-label={firstSelectLabel}
          >
            {(isWatch ? WATCH_CHANNELS : NEWS_CHANNELS).map(ch => (
              <option key={ch.value || 'all'} value={ch.value}>
                {ch.value ? (ch.value.toLowerCase() === 'unsaved' ? t(lang, 'unsaved') : ch.label) : firstSelectLabel}
              </option>
            ))}
          </select>
          <select
            className="rail-select"
            value={month}
            onChange={e => onMonthChange(e.target.value)}
            aria-label={t(lang, 'monthAll')}
          >
            <option value="">{t(lang, 'monthAll')}</option>
            {months.map(m => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="feed-list">
        {loading && items.length === 0 && (
          <div className="feed-state">{t(lang, 'loading')}</div>
        )}

        {error && items.length === 0 && (
          <div className="feed-state">
            <span>{error}</span>
            <button type="button" className="load-more-btn" onClick={onRetry}>
              {t(lang, 'retry')}
            </button>
          </div>
        )}

        {!loading && !error && items.length === 0 && (
          <div className="feed-state">{t(lang, 'noItems')}</div>
        )}

        {items.map(item => {
          const isDone = item.progress?.status === 'done'
          const duration = formatDuration(item.duration_sec)
          const channelKey = (item.channel || item.source || '').trim().toLowerCase()
          const isUnsaved = channelKey === 'unsaved'
          return (
            <button
              key={item.id}
              type="button"
              className={`feed-item${item.id === activeId ? ' active' : ''}${isDone ? ' done' : ''}`}
              onClick={() => onSelectItem(item)}
            >
              <div className="feed-item-top">
                <span className="feed-channel-wrap">
                  <span className={`feed-channel${isUnsaved ? ' channel-badge-unsaved' : ''}`}>
                    {isUnsaved ? t(lang, 'unsaved') : formatChannel(item.channel, item.source)}
                  </span>
                </span>
                <span className="feed-date-wrap">
                  {isDone && (
                    <span className="feed-done-check" aria-label={t(lang, 'done')}>
                      ✓
                    </span>
                  )}
                  <span className="feed-date">
                    {isWatch && duration ? duration : formatDate(item.published_at, lang)}
                  </span>
                </span>
              </div>
              <div className="feed-title" lang="nl">
                {item.title}
              </div>
            </button>
          )
        })}

        {hasMore && (
          <button
            type="button"
            className="load-more-btn"
            disabled={loadingMore}
            onClick={onLoadMore}
          >
            {loadingMore ? t(lang, 'loading') : t(lang, 'loadMore')}
          </button>
        )}
      </div>
    </aside>
  )
}
