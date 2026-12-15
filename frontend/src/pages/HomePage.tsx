import { useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { audioPlayer } from '../audio/player'
import { Icon } from '../components/Icons'
import { LoadState, useLoad } from '../components/LoadState'
import { getHomeCached, prefetchLearnSession, prefetchReviewSession } from '../session/cache'

const actions = [
  ['Learn', '/learn', 'learn_remaining', prefetchLearnSession],
  ['Review', '/review', 'review_due', prefetchReviewSession],
] as const

export function HomePage() {
  const { data, failed, retry } = useLoad(getHomeCached)
  useEffect(() => {
    if (!data) return
    for (const [, , key, prefetch] of actions) {
      if (data[key] > 0) prefetch()
    }
  }, [data])
  const navigate = useNavigate()
  const date = new Date()
  const day = date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'Europe/Amsterdam' })
  const monthDay = date.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', timeZone: 'Europe/Amsterdam' })

  return (
    <section aria-label="今日学习" aria-busy={!data && !failed}
      className="flex flex-1 flex-col items-center gap-4 pb-3 pt-8 md:py-12">
      <Link to="/stats" aria-label="查看学习统计" className="frost flex min-h-44 min-w-[min(11rem,100%)] max-w-full px-6 py-5 text-center wrap-anywhere flex-col items-center justify-center gap-2 rounded-lg">
        <Icon name="calendar" size={30} />
        {data ? <>
          <h1 className="text-2xl font-semibold">{data.checked_in_today ? '已签到' : '签到'}</h1>
          <time className="text-[var(--ink-muted)] tabular-nums">{monthDay} {day}.</time>{' '}
          <span className="rounded-pill bg-[var(--accent-teal-ink)] px-3 py-1 text-sm font-medium text-white">
            {data.streak_days}d streak
          </span>
        </> : failed ? <h1 className="text-2xl font-semibold">签到</h1>
          : <span className="h-24 w-24 rounded-sm bg-white/40" aria-hidden="true" />}
      </Link>
      {failed && <LoadState failed retry={retry} />}
      <div className="mt-auto grid w-full max-w-lg grid-cols-[repeat(auto-fit,minmax(min(9rem,100%),1fr))] gap-3">
        {actions.map(([label, path, key, prefetch]) => (
          <button key={path} disabled={!data} className="frost frost-strong flex min-h-32 flex-col items-center justify-center gap-2 rounded-lg p-4 text-xl font-semibold disabled:opacity-60"
            onPointerDown={data && data[key] > 0 ? () => prefetch() : undefined}
            onFocus={data && data[key] > 0 ? () => prefetch() : undefined}
            onClick={() => {
              audioPlayer.unlock()
              navigate(path)
            }}>
            {label}{' '}
            {data ? <span className="text-4xl text-[var(--accent-terracotta)] tabular-nums">{data[key]}</span>
              : failed ? <span className="text-4xl">—</span>
              : <span className="h-10 w-12 rounded-sm bg-black/5" aria-hidden="true" />}
          </button>
        ))}
      </div>
    </section>
  )
}
