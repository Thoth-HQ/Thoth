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
      {/* Mistakes card */}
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
