import { localizeLabel } from '../i18n/messages'
import { Icon, type IconName } from './Icons'

export function PaperRow({ icon, iconTone = 'text-[var(--ink-muted)]', label, count }: {
  icon: IconName
  iconTone?: string
  label: string
  count?: number
}) {
  return (
    <span className="flex min-h-[54px] items-center gap-3.5 px-4 text-left font-medium">
      <span className={iconTone}><Icon name={icon} size={22} /></span>
      <span className="flex-1">{localizeLabel(label)}</span>
      {count !== undefined && <span className="text-sm text-[var(--ink-soft)] tabular-nums">{count}</span>}
      <span className="text-[var(--ink-soft)]"><Icon name="chevronRight" size={18} /></span>
    </span>
  )
}
