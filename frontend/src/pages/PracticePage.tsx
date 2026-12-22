import { Link } from 'react-router-dom'
import { getStats } from '../api/client'
import { audioPlayer } from '../audio/player'
import { useLoad } from '../components/LoadState'
import { PaperRow } from '../components/PaperRow'
import { getPracticeGroups } from '../features/registry'

const groups = getPracticeGroups()

export function PracticePage() {
  const { data: stats } = useLoad(getStats)

  return (
    <>
      <h1 className="text-3xl font-bold tracking-tight">Practice</h1>
      {(stats?.totals.mistakes ?? 0) > 0 && (
        <Link to="/practice/mistakes" onClick={audioPlayer.unlock}
          className="flex min-h-[76px] items-center justify-between gap-4 rounded-md bg-[var(--surface-terracotta-soft)] px-5 py-4">
          <div className="flex flex-col">
            <span className="text-sm font-medium text-[var(--accent-terracotta)]">Mistakes</span>
            <span className="text-2xl font-bold leading-tight text-[var(--accent-terracotta)] tabular-nums">
              {stats!.totals.mistakes}
            </span>
          </div>
          <span className="inline-flex min-h-[40px] items-center rounded-pill bg-[var(--action-primary)] px-5 text-sm font-semibold text-white">
            Start
          </span>
        </Link>
      )}
      <div className="grid gap-5 md:grid-cols-2 md:items-start">
        {groups.map(group => (
          <section key={group.id}>
            <h2 className="mb-2 px-1 text-[15px] font-semibold text-[var(--ink-muted)]">{group.label}</h2>
            <div className="paper-card divide-y divide-[var(--border-subtle)] rounded-md">
              {group.items.map(item => {
                const count = item.badgeKey ? stats?.totals[item.badgeKey] ?? 0 : undefined
                if (count !== undefined && count <= 0) return null
                return (
                  <Link key={item.id} to={item.path} onClick={audioPlayer.unlock} className="block">
                    <PaperRow icon={item.icon} iconTone={item.iconTone} label={item.label} count={count} />
                  </Link>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </>
  )
}
