import { useT, localizeLabel } from '../i18n/messages'
import { useCallback, useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { audioPlayer } from '../audio/player'
import { Icon } from '../components/Icons'
import { LoadState, useLoad } from '../components/LoadState'
import { getHomeCached, prefetchLearnSession, prefetchReviewSession, syncHomePacks } from '../session/cache'
import { usePreferences } from '../session/preferences'

const actions = [
  ['Learn', '/learn', 'learn_remaining'],
  ['Review', '/review', 'review_due'],
] as const

export function HomePage() {
  const t = useT()
  const { data, failed, retry } = useLoad(getHomeCached)
  const { reviewBatchSize, language } = usePreferences()
  const prefetch = useCallback((key: 'learn_remaining' | 'review_due') => {
    if (key === 'learn_remaining') prefetchLearnSession()
    else prefetchReviewSession(reviewBatchSize > 0 ? { limit: reviewBatchSize } : undefined)
  }, [reviewBatchSize])

  useEffect(() => {
    if (!data) return
    void syncHomePacks(data)
    for (const [, , key] of actions) {
      if (data[key] > 0) prefetch(key)
    }
  }, [data, prefetch])
  const navigate = useNavigate()
  const date = new Date()
  const day = date.toLocaleDateString(language === 'zh' ? 'zh-CN' : 'en-US', { weekday: 'short', timeZone: 'Europe/Amsterdam' })
  const monthDay = date.toLocaleDateString(language === 'zh' ? 'zh-CN' : 'en-US', { month: '2-digit', day: '2-digit', timeZone: 'Europe/Amsterdam' })

  return (
    <section aria-label={t("Today's study")} aria-busy={!data && !failed}
      className="flex flex-1 flex-col items-center gap-4 pb-2 pt-4 md:py-8">
      <div className="my-auto flex w-full flex-col items-center gap-3 py-6">
        <Link to="/me" aria-label={t('Open Me')}
          className="frost frost-strong flex min-h-40 min-w-40 max-w-full flex-col items-center justify-center gap-1.5 rounded-lg p-5 text-center wrap-anywhere">
          <Icon name="calendar" size={28} />
          {data ? <>
            <h1 className="text-xl font-semibold">{data.checked_in_today ? t('Checked in') : t('Check in')}</h1>
            <time className="text-sm text-[var(--ink-muted)] tabular-nums">{monthDay} {day}{language === 'en' && '.'}</time>
          </> : failed ? <h1 className="text-xl font-semibold">{t('Check in')}</h1>
            : <span className="h-14 w-20 rounded-sm bg-white/40" aria-hidden="true" />}
        </Link>
        {failed && <LoadState failed retry={retry} />}
      </div>
      <div className="grid w-full max-w-lg grid-cols-[repeat(auto-fit,minmax(min(9rem,100%),1fr))] gap-3">
        {actions.map(([label, path, key]) => (
          <button key={path} disabled={!data}
            className="frost frost-strong flex min-h-28 flex-col items-start justify-between rounded-lg px-5 py-4 text-left disabled:opacity-60"
            onPointerDown={data && data[key] > 0 ? () => prefetch(key) : undefined}
            onFocus={data && data[key] > 0 ? () => prefetch(key) : undefined}
            onClick={() => {
              audioPlayer.unlock()
              navigate(path)
            }}>
            <span className="text-lg font-semibold text-[var(--ink)]">{localizeLabel(label)}</span>{' '}
            {data ? <span className="text-3xl font-bold text-[var(--accent-terracotta)] tabular-nums">{data[key]}</span>
              : failed ? <span className="text-3xl font-bold">—</span>
              : <span className="h-9 w-12 rounded-sm bg-black/5" aria-hidden="true" />}
          </button>
        ))}
      </div>
    </section>
  )
}
