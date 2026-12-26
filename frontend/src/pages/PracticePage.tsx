import { useT, localizeLabel } from '../i18n/messages'
import { Link } from 'react-router-dom'
import { audioPlayer } from '../audio/player'
import { PaperRow } from '../components/PaperRow'
import { getPracticeGroups } from '../features/registry'

const groups = getPracticeGroups()

export function PracticePage() {
  const t = useT()
  return (
    <>
      <h1 className="text-3xl font-bold tracking-tight">{t('Practice')}</h1>
      <div className="grid gap-5 md:grid-cols-2 md:items-start">
        {groups.map(group => (
          <section key={group.id}>
            <h2 className="mb-2 px-1 text-[15px] font-semibold text-[var(--ink-muted)]">{localizeLabel(group.label)}</h2>
            <div className="paper-card divide-y divide-[var(--border-subtle)] rounded-md">
              {group.items.map(item => (
                <Link key={item.id} to={item.path} onClick={audioPlayer.unlock} className="block">
                  <PaperRow icon={item.icon} iconTone={item.iconTone} label={localizeLabel(item.label)} />
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  )
}
