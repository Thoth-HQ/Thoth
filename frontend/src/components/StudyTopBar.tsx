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
    <header className="mb-3 flex shrink-0 items-center">
      <button className={action} aria-label="返回首页" onClick={() => {
        audioPlayer.stop()
        navigate('/')
      }}><Icon name="back" /></button>
      <span className="mr-auto font-medium tabular-nums">{completed}/{total}</span>
      {onUndo && <button className={action} aria-label="撤销" disabled={busy || !canUndo} onClick={onUndo}>
        <Icon name="undo" />
      </button>}
      <button aria-label="收藏" aria-pressed={isFavorite} disabled={busy} onClick={onFavorite}
        className={action + (isFavorite ? ' text-[var(--accent-amber)] [&_svg]:fill-[var(--accent-amber-bar)]' : '')}>
        <Icon name="star" />
      </button>
      <button aria-label="标为熟词" disabled={busy} onClick={onMastered} className={action + ' font-semibold'}>熟</button>
    </header>
  )
}
