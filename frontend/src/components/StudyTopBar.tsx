import { useNavigate } from 'react-router-dom'
import { audioPlayer } from '../audio/player'
import { Icon } from './Icons'

type Props = {
  completed: number
  total: number
  busy: boolean
  canUndo?: boolean
  onUndo?: () => void
  isFavorite: boolean
  onFavorite: () => void
  onMastered: () => void
}

const action = 'grid min-h-[44px] min-w-[44px] place-items-center rounded-sm disabled:opacity-40'

export function StudyTopBar({ completed, total, busy, canUndo, onUndo, isFavorite, onFavorite, onMastered }: Props) {
  const navigate = useNavigate()
  return (
    <header className="mb-3 flex shrink-0 items-center gap-1">
      <button className={action} aria-label="Back to Home" onClick={() => {
        audioPlayer.stop()
        navigate('/')
      }}><Icon name="back" /></button>
      <span className="mr-auto font-medium tabular-nums">{completed}/{total}</span>
      {onUndo && <button className={action} aria-label="Undo" disabled={busy || !canUndo} onClick={onUndo}>
        <Icon name="undo" />
      </button>}
      <button aria-label="Favorite" aria-pressed={isFavorite} disabled={busy} onClick={onFavorite}
        className={action + (isFavorite ? ' text-[var(--accent-amber)] [&_svg]:fill-[var(--accent-amber-bar)]' : '')}>
        <Icon name="star" />
      </button>
      <button aria-label="Mark as known" disabled={busy} onClick={onMastered}
        className="frost frost-strong min-h-[44px] rounded-pill px-4 text-sm font-semibold disabled:opacity-40">
        Known
      </button>
    </header>
  )
}
