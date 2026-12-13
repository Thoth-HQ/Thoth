import { useSyncExternalStore } from 'react'
import { audioPlayer } from '../audio/player'

export function AudioStatus({ url }: { url?: string | null }) {
  const { currentUrl, status } = useSyncExternalStore(audioPlayer.subscribe, audioPlayer.getState)
  if (!url || currentUrl !== url || (status !== 'blocked' && status !== 'error')) return null
  return <span role="status" className="text-sm text-[var(--ink-muted)]">
    {status === 'blocked' ? '请手动播放发音' : '发音加载失败'}
  </span>
}
