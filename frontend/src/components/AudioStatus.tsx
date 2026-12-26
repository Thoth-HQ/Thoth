import { useT } from '../i18n/messages'
import { useSyncExternalStore } from 'react'
import { audioPlayer, audioTargetKey } from '../audio/player'

export function AudioStatus({ url, text }: { url?: string | null; text?: string | null }) {
  const t = useT()
  const { currentUrl, status } = useSyncExternalStore(audioPlayer.subscribe, audioPlayer.getState)
  const key = audioTargetKey(url, text)
  if (!key || currentUrl !== key || (status !== 'blocked' && status !== 'error')) return null
  return <span role="status" className="text-sm text-[var(--ink-muted)]">
    {status === 'blocked' ? t('Tap to play audio') : t('Audio unavailable')}
  </span>
}
