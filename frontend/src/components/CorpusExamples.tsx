import { useT, localizeLabel, gloss, writeError } from '../i18n/messages'
import { useIsDemo } from '../session/demoMode'
import { useCallback, useEffect, useRef, useState } from 'react'
import { audioPlayer } from '../audio/player'
import { toggleSavedSentence, useSavedSentenceId } from '../session/extrasStore'
import type { CorpusRegister, CorpusSentence } from '../types/api'
import { AudioStatus } from './AudioStatus'
import { TokenizedSentence, type Lookup } from './ExampleSentence'
import { Icon } from './Icons'

const registers: readonly [CorpusRegister, string][] = [
  ['all', 'All'],
  ['spoken', 'Spoken'],
  ['formal', 'Formal'],
]

export type CorpusPage = {
  items: CorpusSentence[]
  has_more: boolean
}

export function useCorpusFeed(
  enabled: boolean,
  loadPage: (register: CorpusRegister, offset: number) => Promise<CorpusPage>,
  resetKey: string | number,
) {
  const [register, setRegister] = useState<CorpusRegister>('all')
  const [items, setItems] = useState<CorpusSentence[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [failed, setFailed] = useState(false)
  const [reloadSeq, setReloadSeq] = useState(0)

  const loadRef = useRef(loadPage)
  loadRef.current = loadPage
  const seqRef = useRef(0)
  const lastResetRef = useRef(resetKey)

  if (lastResetRef.current !== resetKey) {
    lastResetRef.current = resetKey
    if (register !== 'all') setRegister('all')
  }

  useEffect(() => {
    const token = ++seqRef.current
    if (!enabled) {
      setLoading(false)
      setLoadingMore(false)
      setFailed(false)
      return
    }
    setLoading(true)
    setLoadingMore(false)
    setFailed(false)
    setItems([])
    setHasMore(false)
    loadRef.current(register, 0)
      .then(result => {
        if (seqRef.current !== token) return
        setItems(result.items)
        setHasMore(result.has_more)
        setLoading(false)
      })
      .catch(() => {
        if (seqRef.current !== token) return
        setFailed(true)
        setLoading(false)
      })
    return () => {
      if (seqRef.current === token) seqRef.current++
    }
  }, [enabled, register, resetKey, reloadSeq])

  const loadMore = useCallback(() => {
    if (!enabled || loading || loadingMore || !hasMore) return
    const token = ++seqRef.current
    setLoadingMore(true)
    setFailed(false)
    loadRef.current(register, items.length)
      .then(result => {
        if (seqRef.current !== token) return
        setItems(prev => {
          const seen = new Set(prev.map(entry => entry.id))
          return [...prev, ...result.items.filter(entry => !seen.has(entry.id))]
        })
        setHasMore(result.has_more)
        setLoadingMore(false)
      })
      .catch(() => {
        if (seqRef.current !== token) return
        setFailed(true)
        setLoadingMore(false)
      })
  }, [enabled, loading, loadingMore, hasMore, register, items.length])

  const retry = useCallback(() => {
    if (items.length > 0 && hasMore) loadMore()
    else setReloadSeq(value => value + 1)
  }, [items.length, hasMore, loadMore])

  return {
    register,
    setRegister,
    items,
    hasMore,
    loading,
    loadingMore,
    failed,
    loadMore,
    retry,
  }
}

function CorpusRow({ item, wordId, onLookup }: {
  item: CorpusSentence
  wordId?: number
  onLookup: Lookup
}) {
  const t = useT()
  const isDemo = useIsDemo()
  const savedId = useSavedSentenceId(item.nl)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function bookmark() {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await toggleSavedSentence({
        word_id: wordId,
        nl: item.nl,
        en: item.en, zh: item.zh,
        source_type: 'corpus',
        target_forms: item.highlights?.length ? item.highlights : undefined,
      })
    } catch (reason) {
      setError(writeError(reason, t('Could not save. Try again.')))
    } finally {
      setSaving(false)
    }
  }

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-2 py-3 [&_[role=status]]:col-span-full">
      <div className="min-w-0 break-words">
        <TokenizedSentence nl={item.nl} targetForms={item.highlights} onLookup={onLookup} className="text-base leading-7" />
        <p className="mt-0.5 text-sm text-[var(--ink-muted)]">{gloss(item)}</p>
        {(item.register === 'spoken' || item.register === 'formal') && (
          <span className="mt-1 inline-block rounded-pill bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--ink-muted)]">
            {item.register === 'spoken' ? t('Spoken') : t('Formal')}
          </span>
        )}
        {error && <p role="alert" className="mt-1 text-sm text-[var(--accent-danger)]">{error}</p>}
      </div>
      <button type="button" aria-label={t('Play example')}
        onClick={() => void audioPlayer.play(null, { text: item.nl })}
        className="grid min-h-[44px] min-w-[44px] place-items-center text-[var(--ink-muted)]">
        <Icon name="sound" size={18} />
      </button>
      {!isDemo && <button type="button"
        aria-label={savedId ? t('Remove saved sentence') : t('Save sentence')}
        aria-pressed={!!savedId}
        disabled={saving}
        onClick={() => void bookmark()}
        className={'grid min-h-[44px] min-w-[44px] place-items-center disabled:opacity-50 ' +
          (savedId ? 'text-[var(--accent-noun)] [&_svg]:fill-[var(--accent-noun)]' : 'text-[var(--ink-muted)]')}>
        <Icon name="bookmark" size={18} />
      </button>}
      <AudioStatus text={item.nl} />
    </li>
  )
}

export function CorpusExamples({
  items, register, onRegisterChange, loading, failed, hasMore, loadingMore, onRetry, onLoadMore, onLookup, wordId,
}: {
  items: CorpusSentence[]
  register: CorpusRegister
  onRegisterChange: (register: CorpusRegister) => void
  loading: boolean
  failed: boolean
  hasMore: boolean
  loadingMore: boolean
  onRetry: () => void
  onLoadMore: () => void
  onLookup: Lookup
  wordId?: number
}) {
  const t = useT()
  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label={t('Register')} className="grid grid-cols-3 gap-1 rounded-pill bg-[var(--surface-muted)] p-1">
        {registers.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={register === value}
            onClick={() => onRegisterChange(value)}
            className="min-h-[36px] min-w-0 rounded-pill px-2 text-xs font-medium text-[var(--ink-muted)] transition-colors aria-pressed:bg-[var(--surface-card)] aria-pressed:font-semibold aria-pressed:text-[var(--ink)] aria-pressed:shadow-xs">
            {localizeLabel(label)}
          </button>
        ))}
      </div>
      {loading && <p role="status" className="py-4 text-center text-sm text-[var(--ink-muted)]">{t('Loading examples')}</p>}
      {!loading && items.length > 0 && (
        <ul className="divide-y divide-black/10">
          {items.map(item => <CorpusRow key={item.id} item={item} wordId={wordId} onLookup={onLookup} />)}
        </ul>
      )}
      {!loading && !failed && items.length === 0 && (
        <p className="py-4 text-center text-sm text-[var(--ink-muted)]">{t('No matching examples')}</p>
      )}
      {failed && (
        <p role="alert" className="py-2 text-center text-sm text-[var(--accent-danger)]">
          {t('Could not load examples')}{' '}
          <button type="button" onClick={onRetry} className="font-semibold underline">{t('Retry')}</button>
        </p>
      )}
      {!loading && hasMore && (
        <button type="button" disabled={loadingMore} onClick={onLoadMore}
          className="min-h-[44px] w-full rounded-sm text-sm font-semibold text-[var(--accent-terracotta)] disabled:opacity-50">
          {loadingMore ? t('Loading') : t('Load more')}
        </button>
      )}
    </div>
  )
}
