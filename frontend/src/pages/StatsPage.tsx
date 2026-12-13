import { getStats } from '../api/client'
import { DeckProgress } from '../components/DeckProgress'
import { LoadState, useLoad } from '../components/LoadState'
import type { StatsResult, User } from '../types/api'

function Summary({ stats }: { stats: StatsResult }) {
  const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' })
  const history = new Map(stats.checkins.map(entry => [entry.date, entry]))
  const today = history.get(date)
  const metrics = [
    ['今日新学', today?.learned_count ?? 0], ['今日复习', today?.reviewed_count ?? 0],
    ['已学', stats.totals.learned], ['已熟', stats.totals.mastered],
  ]
  return (
    <>
      <section className="frost rounded-md p-4">
        <h1 className="flex items-baseline gap-2 font-medium">
          <span className="text-4xl font-semibold text-[var(--accent-teal-ink)]">{stats.streak_days}</span>天连续学习
        </h1>
        <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {metrics.map(([label, count]) => <div key={label}>
            <dt className="text-sm text-[var(--ink-muted)]">{label}</dt>
            <dd className="text-xl font-semibold tabular-nums">{count}</dd>
          </div>)}
        </dl>
      </section>
      <section className="frost rounded-md p-4">
        <h2 className="mb-3 font-semibold">近 30 天</h2>
        <ol className="grid grid-cols-10 gap-2 md:grid-cols-15">
          {Array.from({ length: 30 }, (_, index) => {
            const day = new Date(Date.parse(date) - (29 - index) * 86400000).toISOString().slice(0, 10)
            const record = history.get(day)
            const learned = record?.learned_count ?? 0
            const reviewed = record?.reviewed_count ?? 0
            const count = learned + reviewed
            const title = `${day} 新学 ${learned}，复习 ${reviewed}`
            const shade = count === 0 ? 'bg-black/8' : 'bg-[var(--accent-teal-ink)] ' +
              (count < 10 ? 'opacity-45' : count < 30 ? 'opacity-75' : 'opacity-100')
            return <li key={day} aria-label={title} title={title}
              className={'aspect-square rounded-sm ' + shade} />
          })}
        </ol>
      </section>
      <section className="frost rounded-md p-4">
        <h2 className="font-semibold">词书进度</h2>
        {stats.decks.map(deck => <div className="mt-3" key={deck.id}><DeckProgress deck={deck} /></div>)}
      </section>
    </>
  )
}

export function StatsPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const { data, failed, retry } = useLoad(getStats)
  return (
    <>
      {data ? <Summary stats={data} /> : <LoadState failed={failed} retry={retry} />}
      <section className="frost flex items-center justify-between gap-3 rounded-md p-4">
        <div className="min-w-0 wrap-anywhere">
          {user.display_name && <h2 className="font-semibold">{user.display_name}</h2>}
          <p className="text-[var(--ink-muted)]">{user.email}</p>
        </div>
        <button className="shrink-0 font-medium underline" onClick={onLogout}>退出登录</button>
      </section>
    </>
  )
}
