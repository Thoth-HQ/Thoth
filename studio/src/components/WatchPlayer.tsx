import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react'
import { formatDate, formatTimestamp, pickMeaning, t } from '../i18n.ts'
import type {
  Language,
  LookupResult,
  StudioContentResponse,
  SubtitleCue,
  VocabHighlight,
} from '../types.ts'
import { tokenizeSentence } from '../utils/segmenter.ts'
import { parseSubtitles } from '../utils/subtitles.ts'
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  ExpandIcon,
  PlusIcon,
  ShrinkIcon,
  UploadMediaIcon,
} from './Icons.tsx'

interface YTPlayerInstance {
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void
  getCurrentTime: () => number
  getPlayerState: () => number
  pauseVideo?: () => void
  setPlaybackRate?: (rate: number) => void
  destroy: () => void
}

interface YTNamespace {
  Player: new (
    elementId: string | HTMLElement,
    options: {
      events?: {
        onReady?: () => void
        onStateChange?: (event: { data: number }) => void
        onError?: (event: { data: number }) => void
      }
    },
  ) => YTPlayerInstance
}

declare global {
  interface Window {
    YT?: YTNamespace
    onYouTubeIframeAPIReady?: () => void
  }
}

let ytApiPromise: Promise<YTNamespace | null> | null = null

function loadYouTubeIframeApi(): Promise<YTNamespace | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null)
  }
  if (window.YT?.Player) return Promise.resolve(window.YT)
  if (ytApiPromise) return ytApiPromise

  ytApiPromise = new Promise(resolve => {
    const timeout = window.setTimeout(() => resolve(null), 5000)
    const prevReady = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timeout)
      prevReady?.()
      resolve(window.YT ?? null)
    }
    const script = document.createElement('script')
    script.src = 'https://www.youtube.com/iframe_api'
    script.async = true
    script.onerror = () => {
      window.clearTimeout(timeout)
      resolve(null)
    }
    document.head.appendChild(script)
  })
  return ytApiPromise
}

function getTokenHighlight(
  normalized: string,
  highlights: Record<string, VocabHighlight>,
  lemmaMap: Record<string, string>,
): 'lapse' | 'learned' | null {
  if (!normalized) return null
  const mappedLemma = lemmaMap[normalized]
  const entry = highlights[normalized] ?? (mappedLemma ? highlights[mappedLemma] : undefined)
  if (!entry) return null
  if (entry.lapses >= 2) return 'lapse'
  if (entry.status === 'learned') return 'learned'
  return null
}

function findCueIndexAtMs(cues: SubtitleCue[], ms: number): number {
  return cues.findIndex((cue, i) => {
    const nextStart = cues[i + 1]?.start_ms ?? Number.POSITIVE_INFINITY
    return ms >= cue.start_ms && ms < nextStart
  })
}

const SPEED_OPTIONS = [0.75, 0.85, 1, 1.25] as const

interface WatchPlayerProps {
  lang: Language
  isDemo: boolean
  isMobile: boolean
  content: StudioContentResponse
  selectedSurface: string
  selectedSentence: string
  selectedWordKey: string
  lookup: LookupResult | null
  isPromoted: boolean
  highlights: Record<string, VocabHighlight>
  lemmaMap: Record<string, string>
  savingDone: boolean
  onBackToList?: () => void
  onToggleDone: () => void
  onSelectWord: (surface: string, sentence: string) => void
  onSelectSentence: (sentence: string) => void
  onPromoteWord?: () => void
  onOpenMobileInspector?: () => void
}

export function WatchPlayer({
  lang,
  isDemo,
  isMobile,
  content,
  selectedSurface,
  selectedSentence,
  selectedWordKey,
  lookup,
  isPromoted,
  highlights,
  lemmaMap,
  savingDone,
  onBackToList,
  onToggleDone,
  onSelectWord,
  onSelectSentence,
  onPromoteWord,
  onOpenMobileInspector,
}: WatchPlayerProps) {
  const iframeId = useId().replace(/:/g, '')
  const playerRef = useRef<YTPlayerInstance | null>(null)
  const localVideoRef = useRef<HTMLVideoElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const pollRef = useRef<number | null>(null)
  const cueRefs = useRef<(HTMLDivElement | null)[]>([])

  const [manualCues, setManualCues] = useState<SubtitleCue[] | null>(null)
  const [pasteOpen, setPasteOpen] = useState(!content.transcript_available && content.cues.length === 0)
  const [pasteRaw, setPasteRaw] = useState('')
  const [activeCueIdx, setActiveCueIdx] = useState(0)
  const [webFullscreen, setWebFullscreen] = useState(false)
  const [embedBlocked, setEmbedBlocked] = useState(false)
  const [localMediaUrl, setLocalMediaUrl] = useState<string | null>(null)
  const [autoPause, setAutoPause] = useState(false)
  const [playbackRate, setPlaybackRate] = useState<number>(0.85)
  const autoPauseRef = useRef(autoPause)
  autoPauseRef.current = autoPause
  const activeCueIdxRef = useRef(activeCueIdx)
  activeCueIdxRef.current = activeCueIdx

  const cues = manualCues ?? content.cues
  const cuesRef = useRef(cues)
  cuesRef.current = cues
  const youtubeId = content.youtube_id ?? content.item.youtube_id

  useEffect(() => {
    setManualCues(null)
    setPasteRaw('')
    setPasteOpen(!content.transcript_available && content.cues.length === 0)
    setActiveCueIdx(0)
    setEmbedBlocked(false)
    setLocalMediaUrl(prev => {
      if (prev) URL.revokeObjectURL(prev)
      return null
    })
  }, [content.item.id, content.transcript_available, content.cues.length])

  useEffect(() => {
    return () => {
      if (localMediaUrl) URL.revokeObjectURL(localMediaUrl)
    }
  }, [localMediaUrl])

  useEffect(() => {
    if (!selectedSentence) return
    const idx = cues.findIndex(c => c.text === selectedSentence)
    if (idx !== -1) {
      setActiveCueIdx(idx)
    }
  }, [selectedSentence, cues])

  useEffect(() => {
    const el = cueRefs.current[activeCueIdx]
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [activeCueIdx])

  useEffect(() => {
    if (!webFullscreen) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setWebFullscreen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [webFullscreen])

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.playbackRate = playbackRate
    }
    try {
      playerRef.current?.setPlaybackRate?.(playbackRate)
    } catch {
      // ignore if YT player not ready
    }
  }, [playbackRate, localMediaUrl])

  useEffect(() => {
    if (!youtubeId || localMediaUrl) return
    let cancelled = false

    function stopPoll() {
      if (pollRef.current !== null) {
        window.clearInterval(pollRef.current)
        pollRef.current = null
      }
    }

    void loadYouTubeIframeApi().then(YT => {
      if (cancelled || !YT?.Player) return
      const iframeEl = document.getElementById(iframeId)
      if (!iframeEl) return
      try {
        playerRef.current = new YT.Player(iframeId, {
          events: {
            onReady: () => {
              try {
                playerRef.current?.setPlaybackRate?.(playbackRate)
              } catch {
                // ignore
              }
            },
            onError: event => {
              if (event.data === 101 || event.data === 150) {
                setEmbedBlocked(true)
              }
            },
            onStateChange: event => {
              if (event.data === 1) {
                stopPoll()
                pollRef.current = window.setInterval(() => {
                  const sec = playerRef.current?.getCurrentTime?.()
                  if (typeof sec !== 'number' || Number.isNaN(sec)) return
                  const ms = sec * 1000
                  const idx = findCueIndexAtMs(cuesRef.current, ms)
                  if (idx !== -1 && idx !== activeCueIdxRef.current) {
                    if (autoPauseRef.current) {
                      playerRef.current?.pauseVideo?.()
                    }
                    setActiveCueIdx(idx)
                  }
                }, 250)
              } else {
                stopPoll()
              }
            },
          },
        })
      } catch {
        // Ignore YouTube iframe API init errors
      }
    })

    return () => {
      cancelled = true
      stopPoll()
      try {
        playerRef.current?.destroy()
      } catch {
        // ignore
      }
      playerRef.current = null
    }
  }, [iframeId, youtubeId, localMediaUrl, playbackRate])

  function handleSeek(idx: number) {
    setActiveCueIdx(idx)
    const cue = cues[idx]
    if (!cue) return
    onSelectSentence(cue.text)
    const targetSec = cue.start_ms / 1000
    if (localVideoRef.current) {
      localVideoRef.current.currentTime = targetSec
      void localVideoRef.current.play().catch(() => {})
      return
    }
    try {
      playerRef.current?.seekTo(targetSec, true)
    } catch {
      // ignore
    }
  }

  function handleLocalTimeUpdate() {
    const video = localVideoRef.current
    if (!video) return
    const idx = findCueIndexAtMs(cuesRef.current, video.currentTime * 1000)
    if (idx !== -1 && idx !== activeCueIdxRef.current) {
      if (autoPauseRef.current) {
        video.pause()
      }
      setActiveCueIdx(idx)
    }
  }

  function handleLocalFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const nextUrl = URL.createObjectURL(file)
    setLocalMediaUrl(prev => {
      if (prev) URL.revokeObjectURL(prev)
      return nextUrl
    })
    setEmbedBlocked(false)
    e.target.value = ''
  }

  function handleApplySubtitles() {
    const parsed = parseSubtitles(pasteRaw)
    if (parsed.length > 0) {
      setManualCues(parsed)
      setActiveCueIdx(0)
      onSelectSentence(parsed[0].text)
      setPasteOpen(false)
    }
  }

  function cycleSpeed() {
    const idx = SPEED_OPTIONS.indexOf(playbackRate as (typeof SPEED_OPTIONS)[number])
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length]
    setPlaybackRate(next)
  }

  function renderTokens(sentence: string, cueIdx: number) {
    const tokens = tokenizeSentence(sentence)
    return tokens.map((tok, tokIdx) => {
      if (tok.isWhitespace || !tok.word) {
        return <span key={tokIdx}>{tok.raw}</span>
      }
      const hl = getTokenHighlight(tok.normalized, highlights, lemmaMap)
      const isActive =
        Boolean(tok.normalized) &&
        tok.normalized === selectedWordKey &&
        sentence === selectedSentence
      const cls = [
        'tok',
        hl === 'lapse' ? 'lapse' : hl === 'learned' ? 'learned' : '',
        isActive ? 'active' : '',
      ]
        .filter(Boolean)
        .join(' ')
      return (
        <span key={tokIdx}>
          {tok.lead}
          <span
            className={cls}
            data-word={tok.normalized}
            onClick={e => {
              const selectedText = window.getSelection?.()?.toString().trim() ?? ''
              if (selectedText) return
              e.stopPropagation()
              setActiveCueIdx(cueIdx)
              if (localVideoRef.current && !localVideoRef.current.paused) {
                localVideoRef.current.pause()
              } else {
                try {
                  playerRef.current?.pauseVideo?.()
                } catch {
                  // ignore
                }
              }
              onSelectWord(tok.word, sentence)
            }}
          >
            {tok.word}
          </span>
          {tok.trail}
        </span>
      )
    })
  }

  const isDone = content.item.progress?.status === 'done'
  const activeCue = cues[activeCueIdx]
  const activeSec = Math.floor((activeCue?.start_ms ?? 0) / 1000)
  const youtubeWatchUrl = youtubeId
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(youtubeId)}${activeSec > 0 ? `&t=${activeSec}s` : ''}`
    : content.item.url
  const mobileGloss = pickMeaning(lookup, lang)

  return (
    <div className={`watch-stage${webFullscreen ? ' web-fullscreen' : ''}`}>
      <div className="watch-header">
        <div className="watch-header-left">
          {isMobile && onBackToList && !webFullscreen && (
            <button
              type="button"
              className="back-btn"
              aria-label={t(lang, 'backToList')}
              onClick={onBackToList}
            >
              <ChevronLeftIcon />
            </button>
          )}
          <h1 className="watch-header-title" lang="nl" title={content.item.title}>
            {content.item.title}
          </h1>
          <span className="breadcrumb-sep" aria-hidden="true">/</span>
          <span className="article-date">{formatDate(content.item.published_at, lang)}</span>
        </div>

        <div className="watch-header-actions">
          {webFullscreen && (
            <button
              type="button"
              className="watch-action-btn fullscreen-exit-btn"
              aria-label={t(lang, 'exitFullscreen')}
              onClick={() => setWebFullscreen(false)}
            >
              <ShrinkIcon />
              <span>{t(lang, 'exitFullscreen')}</span>
            </button>
          )}

          {!isDemo && !webFullscreen && (
            <button
              type="button"
              className={`status-toggle${isDone ? ' done' : ''}`}
              disabled={savingDone}
              onClick={onToggleDone}
            >
              {isDone && <CheckIcon size={13} />}
              <span>{isDone ? t(lang, 'done') : t(lang, 'markDone')}</span>
            </button>
          )}
        </div>
      </div>

      <div className="watch-body">
        <div className="watch-player-col">
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*,audio/*"
            className="sr-only-input"
            onChange={handleLocalFileChange}
          />

          {(localMediaUrl || youtubeId) && (
            <div className="video-frame-wrap">
              {localMediaUrl ? (
                <video
                  ref={localVideoRef}
                  className="local-video-el"
                  src={localMediaUrl}
                  controls
                  playsInline
                  onTimeUpdate={handleLocalTimeUpdate}
                />
              ) : (
                youtubeId && (
                  <iframe
                    id={iframeId}
                    src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(youtubeId)}?enablejsapi=1&rel=0&hl=nl`}
                    title={content.item.title}
                    referrerPolicy="strict-origin-when-cross-origin"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                  />
                )
              )}
            </div>
          )}

          {/* Control strip directly below the video player */}
          <div className="watch-control-strip" role="toolbar" aria-label="Player controls">
            {localMediaUrl ? (
              <button
                type="button"
                className="watch-strip-btn active"
                onClick={() => {
                  URL.revokeObjectURL(localMediaUrl)
                  setLocalMediaUrl(null)
                }}
              >
                <span>{t(lang, 'useYoutube')}</span>
              </button>
            ) : (
              <button
                type="button"
                className="watch-strip-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                <UploadMediaIcon />
                <span>{t(lang, 'localVideo')}</span>
              </button>
            )}

            <button
              type="button"
              className={`watch-strip-btn${pasteOpen ? ' active' : ''}`}
              aria-pressed={pasteOpen}
              onClick={() => setPasteOpen(prev => !prev)}
            >
              <span>{t(lang, 'pasteSubtitles')}</span>
            </button>

            {youtubeWatchUrl && (
              <a
                className="watch-strip-btn"
                href={youtubeWatchUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>{t(lang, 'openOnYoutube')}</span>
                <ArrowUpRightIcon />
              </a>
            )}

            <button
              type="button"
              className={`watch-strip-btn${autoPause ? ' active' : ''}`}
              aria-pressed={autoPause}
              onClick={() => setAutoPause(prev => !prev)}
            >
              <span>{t(lang, 'autoPause')}</span>
            </button>

            <button
              type="button"
              className="watch-strip-btn mono-chip"
              aria-label="Playback speed"
              onClick={cycleSpeed}
            >
              {`${playbackRate}×`}
            </button>

            <button
              type="button"
              className="watch-strip-btn watch-strip-end"
              aria-pressed={webFullscreen}
              aria-label={webFullscreen ? t(lang, 'exitFullscreen') : t(lang, 'webFullscreen')}
              title={webFullscreen ? t(lang, 'exitFullscreen') : t(lang, 'webFullscreen')}
              onClick={() => setWebFullscreen(prev => !prev)}
            >
              {webFullscreen ? <ShrinkIcon /> : <ExpandIcon />}
            </button>
          </div>

          {webFullscreen && activeCue && (
            <div className="fullscreen-cue-banner" lang="nl">
              {renderTokens(activeCue.text, activeCueIdx)}
            </div>
          )}

          {embedBlocked && !localMediaUrl && (
            <div className="embed-notice" role="status">
              <span>{t(lang, 'embedBlocked')}</span>
              <div className="embed-notice-actions">
                <a
                  className="watch-strip-btn"
                  href={youtubeWatchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span>{t(lang, 'openOnYoutube')}</span>
                  <ArrowUpRightIcon />
                </a>
                <button
                  type="button"
                  className="watch-strip-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadMediaIcon />
                  <span>{t(lang, 'localVideo')}</span>
                </button>
              </div>
            </div>
          )}

          {pasteOpen && (
            <div className="subtitle-paste-box">
              {!content.transcript_available && cues.length === 0 && (
                <div className="field-label">{t(lang, 'noTranscript')}</div>
              )}
              <textarea
                className="subtitle-textarea"
                value={pasteRaw}
                onChange={e => setPasteRaw(e.target.value)}
                placeholder={t(lang, 'subtitlesPlaceholder')}
                aria-label={t(lang, 'pasteSubtitles')}
              />
              <div className="subtitle-paste-actions">
                <button
                  type="button"
                  className="btn-ghost-sm"
                  onClick={() => setPasteOpen(false)}
                >
                  {t(lang, 'cancel')}
                </button>
                <button
                  type="button"
                  className="btn-primary-sm"
                  disabled={!pasteRaw.trim()}
                  onClick={handleApplySubtitles}
                >
                  {t(lang, 'applySubtitles')}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="cue-scroll" role="region" aria-label={t(lang, 'pasteSubtitles')}>
          {cues.length > 0 && (
            <div className="cue-list">
              {cues.map((cue, idx) => {
                const isCurrent = idx === activeCueIdx
                return (
                  <div
                    key={`${cue.start_ms}-${idx}`}
                    ref={el => {
                      cueRefs.current[idx] = el
                    }}
                    className={`cue-row${isCurrent ? ' current' : ''}`}
                  >
                    <button
                      type="button"
                      className="cue-ts"
                      onClick={() => handleSeek(idx)}
                    >
                      {formatTimestamp(cue.start_ms)}
                    </button>
                    <div className="cue-text" lang="nl">
                      {renderTokens(cue.text, idx)}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Mobile compact bottom word bar */}
      {isMobile && selectedSurface && !webFullscreen && (
        <div className="mobile-watch-wordbar">
          <button
            type="button"
            className="mobile-wordbar-info"
            onClick={onOpenMobileInspector}
          >
            <span className="mobile-wordbar-lemma" lang="nl">
              {lookup?.syllables || lookup?.lemma || selectedSurface}
            </span>
            {lookup?.article && (
              <span className={`article-pill ${lookup.article}`}>{lookup.article}</span>
            )}
            {mobileGloss && <span className="mobile-wordbar-meaning">{mobileGloss}</span>}
          </button>
          {!isDemo && onPromoteWord && (
            <button
              type="button"
              className={`mobile-wordbar-add${isPromoted ? ' saved' : ''}`}
              onClick={onPromoteWord}
            >
              {isPromoted ? <CheckIcon size={13} /> : <PlusIcon />}
              <span>{isPromoted ? t(lang, 'inDeck') : 'Add'}</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}
