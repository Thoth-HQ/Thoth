import { useT, localizeLabel, gloss } from '../i18n/messages'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { updateWordFlags } from '../api/client'
import { AudioStatus } from '../components/AudioStatus'
import { Icon } from '../components/Icons'
import { LoadState } from '../components/LoadState'
import { useShortcuts } from '../components/StudySession'
import { ArticlePill } from '../components/WordDetail'
import {
  createAudioWalkController, loadAudioWalkTracks, sampleLocalAudioWalkTracks,
  type AudioWalkSource, type AudioWalkSpeed, type AudioWalkState, type AudioWalkTrack,
} from '../session/audioWalk'
import { recordStudyMutation, warmAudio } from '../session/cache'

const sources: readonly [AudioWalkSource, string][] = [
  ['learned', 'Learned'],
  ['favorites', 'Favorites'],
  ['deck', 'Deck'],
]

const emptyMessages: Record<AudioWalkSource, string> = {
  learned: 'No learned words yet',
  favorites: 'No favorites yet',
  deck: 'No words yet',
}

const speeds: readonly AudioWalkSpeed[] = [0.8, 1, 1.2]

export function AudioWalkPage({ userId }: { userId: number }) {
  const t = useT()
  const controllerRef = useRef<ReturnType<typeof createAudioWalkController> | null>(null)
  if (!controllerRef.current) controllerRef.current = createAudioWalkController()
  const disposedRef = useRef(false)

  const [source, setSource] = useState<AudioWalkSource>('learned')
  const [revision, setRevision] = useState(0)
  const [walk, setWalk] = useState<AudioWalkState>(() => controllerRef.current!.getState())
  const [tracks, setTracks] = useState<AudioWalkTrack[]>(() => {
    const local = sampleLocalAudioWalkTracks(userId, 'learned', 50)
    if (local) controllerRef.current!.setTracks(local, 0)
    return local ?? []
  })
  const [loading, setLoading] = useState(() => sampleLocalAudioWalkTracks(userId, 'learned', 50) === null)
  const [failed, setFailed] = useState(false)
  const [savingStar, setSavingStar] = useState(false)
  const [starErrorWordId, setStarErrorWordId] = useState<number | null>(null)

  const hydratedKeyRef = useRef(tracks.length > 0 ? `${userId}:learned:0` : '')
  const snapshotRef = useRef({ tracks, walk })
  snapshotRef.current = { tracks, walk }

  useEffect(() => {
    let active = controllerRef.current
    if (!active || disposedRef.current) {
      disposedRef.current = false
      active = createAudioWalkController()
      controllerRef.current = active
      const { tracks: savedTracks, walk: savedWalk } = snapshotRef.current
      if (savedTracks.length) active.setTracks(savedTracks, savedWalk.index)
      active.setSpeed(savedWalk.speed)
      active.setIncludeExamples(savedWalk.includeExamples)
      active.setLoop(savedWalk.loop)
    }
    setWalk(active.getState())
    const unsubscribe = active.subscribe(setWalk)
    return () => {
      unsubscribe()
      disposedRef.current = true
      active.dispose()
    }
  }, [])

  useEffect(() => {
    const requestKey = `${userId}:${source}:${revision}`
    if (hydratedKeyRef.current === requestKey) return
    const local = sampleLocalAudioWalkTracks(userId, source, 50)
    if (local) {
      hydratedKeyRef.current = requestKey
      controllerRef.current?.setTracks(local, 0)
      setTracks(local)
      setLoading(false)
      setFailed(false)
      return
    }
    let current = true
    setLoading(true)
    setFailed(false)
    loadAudioWalkTracks(userId, source, 50).then(items => {
      if (!current) return
      hydratedKeyRef.current = requestKey
      controllerRef.current?.setTracks(items, 0)
      setTracks(items)
      setLoading(false)
    }).catch(() => {
      if (!current) return
      setFailed(true)
      setLoading(false)
    })
    return () => { current = false }
  }, [userId, source, revision])

  useEffect(() => {
    if (!tracks.length) return
    const urls = tracks.slice(walk.index, walk.index + 3).flatMap(item =>
      walk.includeExamples && item.example ? [item.audio_word_url, item.example.audio_url] : [item.audio_word_url])
      .filter((u): u is string => Boolean(u))
    if (urls.length) warmAudio(urls)
  }, [tracks, walk.index, walk.includeExamples])

  const selectSource = useCallback((next: AudioWalkSource) => {
    if (next === source) return
    setStarErrorWordId(null)
    controllerRef.current?.stop()
    const local = sampleLocalAudioWalkTracks(userId, next, 50)
    if (local) {
      hydratedKeyRef.current = `${userId}:${next}:${revision}`
      controllerRef.current?.setTracks(local, 0)
      setTracks(local)
      setLoading(false)
      setFailed(false)
    } else {
      hydratedKeyRef.current = ''
      controllerRef.current?.setTracks([], 0)
      setTracks([])
      setLoading(true)
      setFailed(false)
    }
    setSource(next)
  }, [source, userId, revision])

  function reload() {
    hydratedKeyRef.current = ''
    setRevision(value => value + 1)
  }

  function cycleSpeed() {
    const next = speeds[(speeds.indexOf(walk.speed) + 1) % speeds.length]
    controllerRef.current?.setSpeed(next)
  }

  const track = tracks[walk.index]

  useEffect(() => {
    setStarErrorWordId(null)
  }, [walk.index])

  async function toggleStar() {
    if (!track || savingStar) return
    const targetWordId = track.word_id
    setSavingStar(true)
    setStarErrorWordId(null)
    try {
      const saved = await updateWordFlags(targetWordId, { is_favorite: !track.is_favorite })
      recordStudyMutation({
        word_id: saved.word_id ?? targetWordId,
        status: saved.status,
        is_favorite: saved.is_favorite,
        sync_seq: saved.sync_seq,
      })
      setTracks(list => list.map(item =>
        item.word_id === targetWordId ? { ...item, is_favorite: saved.is_favorite } : item))
      controllerRef.current?.setFavorite(targetWordId, saved.is_favorite)
    } catch {
      setStarErrorWordId(targetWordId)
    } finally {
      setSavingStar(false)
    }
  }

  useShortcuts(loading || !tracks.length, {
    ' ': () => void controllerRef.current?.togglePlay(),
    arrowleft: () => controllerRef.current?.prev(),
    arrowright: () => controllerRef.current?.next(),
    r: () => controllerRef.current?.replayCurrent(),
  })

  const stageLabel = walk.status === 'paused'
    ? t('Paused')
    : walk.status === 'playing'
      ? (walk.stage === 'example' ? t('Example') : t('Word'))
      : null

  return (
    <>
      <header className="flex shrink-0 items-center justify-between gap-2 py-2">
        <Link to="/practice" aria-label={t('Back to Practice')} className="grid min-h-[44px] min-w-[44px] place-items-center">
          <Icon name="back" size={22} />
        </Link>
        <span className="text-sm font-semibold tabular-nums">
          {tracks.length > 0 ? `${walk.index + 1} / ${tracks.length}` : t('Audio Walk')}
        </span>
        <button type="button"
          aria-label={(track?.is_favorite ? t('Unstar') + ' ' : t('Star') + ' ') + (track?.lemma ?? 'word')}
          aria-pressed={!!track?.is_favorite}
          disabled={!track || savingStar}
          onClick={() => void toggleStar()}
          className={'grid min-h-[44px] min-w-[44px] place-items-center disabled:opacity-40 ' +
            (track?.is_favorite ? 'text-[var(--accent-amber)] [&_svg]:fill-[var(--accent-amber-bar)]' : 'text-[var(--ink-soft)]')}>
          <Icon name="star" size={20} />
        </button>
      </header>

      <div role="tablist" aria-label={t('Playlist source')}
        className="mx-auto grid w-full max-w-md shrink-0 grid-cols-4 rounded-pill bg-black/8 p-1">
        {sources.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={source === key}
            onClick={() => selectSource(key)}
            className="rounded-pill px-2 text-sm text-[var(--ink-muted)] transition-colors aria-selected:bg-[var(--surface-card)] aria-selected:font-semibold aria-selected:text-[var(--ink)] aria-selected:shadow-xs">
            {localizeLabel(label)}
          </button>
        ))}
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="my-auto flex flex-col gap-3 py-3">
          {loading || failed ? (
            <LoadState failed={failed} retry={reload} />
          ) : !track ? (
            <section className="frost frost-strong rounded-lg p-6 text-center">
              <h1 className="text-lg font-semibold">{localizeLabel(emptyMessages[source])}</h1>
              {source !== 'deck' && (
                <button type="button" onClick={() => selectSource('deck')}
                  className="mt-4 inline-flex min-h-[44px] items-center rounded-pill bg-[var(--action-primary)] px-5 text-sm font-semibold text-white">
                  {t('Listen to active deck')}
                </button>
              )}
            </section>
          ) : (
            <section className="frost frost-strong rounded-lg p-6 text-center">
              {stageLabel && (
                <span className={'inline-flex items-center rounded-pill px-3 py-0.5 text-xs font-semibold ' +
                  (walk.status === 'paused'
                    ? 'bg-[var(--surface-muted)] text-[var(--ink-muted)]'
                    : 'bg-[var(--surface-teal-soft)] text-[var(--accent-teal-ink)]')}>
                  {stageLabel}
                </span>
              )}
              <div className={(stageLabel ? 'mt-3 ' : '') + 'flex flex-wrap items-center justify-center gap-2.5'}>
                <h1 lang="nl" className="text-3xl font-bold wrap-anywhere sm:text-4xl">{track.lemma}</h1>
                {track.article && <ArticlePill article={track.article} />}
              </div>
              <p className="mt-2 text-lg text-[var(--ink-muted)] wrap-anywhere">{gloss(track)}</p>
              {walk.includeExamples && track.example && (
                <div className="mt-5 border-t border-black/10 pt-4 text-left">
                  <p lang="nl" className={'text-base leading-relaxed wrap-anywhere ' +
                    (walk.stage === 'example' ? 'font-semibold text-[var(--ink)]' : 'text-[var(--ink)]')}>
                    {track.example.nl}
                  </p>
                  <p className="mt-1 text-sm text-[var(--ink-muted)] wrap-anywhere">{gloss(track.example)}</p>
                </div>
              )}
              <div className="mt-3 flex justify-center">
                <AudioStatus
                  url={walk.stage === 'example' ? track.example?.audio_url : track.audio_word_url}
                  text={walk.stage === 'example' ? track.example?.nl : track.lemma}
                />
              </div>
              {track && starErrorWordId === track.word_id && (
                <p role="alert" className="mt-2 text-sm text-[var(--accent-danger)]">{t('Could not update favorite. Try again.')}</p>
              )}
            </section>
          )}
        </div>
      </div>

      <footer className="flex shrink-0 flex-col gap-3 py-2">
        <div className="grid grid-cols-3 gap-2">
          <button type="button" aria-label={t('Playback speed')} onClick={cycleSpeed}
            className="frost frost-strong flex min-h-[44px] items-center justify-center rounded-md px-3 text-sm font-semibold text-[var(--ink)] tabular-nums">
            {walk.speed.toFixed(1)}x
          </button>
          <button type="button" aria-pressed={walk.includeExamples}
            onClick={() => controllerRef.current?.setIncludeExamples(!walk.includeExamples)}
            className={'flex min-h-[44px] items-center justify-center rounded-md border px-3 text-sm font-semibold transition-colors ' +
              (walk.includeExamples
                ? 'border-[var(--accent-teal)] bg-[var(--surface-teal-soft)] text-[var(--accent-teal-ink)]'
                : 'frost frost-strong border-transparent text-[var(--ink-muted)]')}>
            {t('Examples')}
          </button>
          <button type="button" aria-pressed={walk.loop}
            onClick={() => controllerRef.current?.setLoop(!walk.loop)}
            className={'flex min-h-[44px] items-center justify-center gap-1.5 rounded-md border px-3 text-sm font-semibold transition-colors ' +
              (walk.loop
                ? 'border-[var(--accent-teal)] bg-[var(--surface-teal-soft)] text-[var(--accent-teal-ink)]'
                : 'frost frost-strong border-transparent text-[var(--ink-muted)]')}>
            <Icon name="repeat" size={16} /> {t('Loop')}
          </button>
        </div>
        <div className="flex items-center justify-center gap-4">
          <button type="button" aria-label={t('Previous word')}
            disabled={!tracks.length || (!walk.loop && walk.index <= 0)}
            onClick={() => controllerRef.current?.prev()}
            className="frost frost-strong grid min-h-[52px] min-w-[52px] place-items-center rounded-pill text-[var(--ink)] disabled:opacity-40">
            <Icon name="prev" size={20} />
          </button>
          <button type="button" aria-label={walk.status === 'playing' ? t('Pause') : t('Play')}
            disabled={!tracks.length}
            onClick={() => void controllerRef.current?.togglePlay()}
            className="inline-flex min-h-[56px] min-w-[136px] items-center justify-center gap-2 rounded-pill bg-[var(--action-primary)] px-6 font-semibold text-white disabled:opacity-40">
            <Icon name={walk.status === 'playing' ? 'pause' : 'play'} size={20} />
            <span>{walk.status === 'playing' ? t('Pause') : t('Play')}</span>
          </button>
          <button type="button" aria-label={t('Next word')}
            disabled={!tracks.length || (!walk.loop && walk.index >= tracks.length - 1)}
            onClick={() => controllerRef.current?.next()}
            className="frost frost-strong grid min-h-[52px] min-w-[52px] place-items-center rounded-pill text-[var(--ink)] disabled:opacity-40">
            <Icon name="next" size={20} />
          </button>
        </div>
      </footer>
    </>
  )
}
