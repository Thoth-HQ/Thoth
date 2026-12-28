import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { formatDuration, formatTimestamp, t } from '../i18n.ts'
import type { Language, LocalBookRecord, SubtitleCue, VocabHighlight } from '../types.ts'
import { tokenizeSentence } from '../utils/segmenter.ts'
import { parseSubtitles } from '../utils/subtitles.ts'
import { ChevronLeftIcon, PauseIcon, PlayIcon } from './Icons.tsx'

const WAVEFORM_BARS = 72
const SPEED_OPTIONS = [0.75, 0.85, 1, 1.25] as const

interface AudioReaderProps {
  lang: Language
  book: LocalBookRecord
  selectedSentence: string
  selectedWordKey: string
  highlights: Record<string, VocabHighlight>
  lemmaMap: Record<string, string>
  onBackToShelf: () => void
  onAttachCues: (cues: SubtitleCue[]) => void
  onUpdatePosition: (positionSec: number, durationSec: number) => void
  onSelectWord: (surface: string, sentence: string) => void
}

function findCueIndexAtMs(cues: SubtitleCue[], ms: number): number {
  return cues.findIndex((cue, i) => {
    const nextStart = cues[i + 1]?.start_ms ?? Number.POSITIVE_INFINITY
    return ms >= cue.start_ms && ms < nextStart
  })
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

async function computeWaveformPeaks(blob: Blob): Promise<number[] | null> {
  const AudioCtx =
    typeof window !== 'undefined'
      ? (window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
      : undefined
  if (!AudioCtx) return null
  let ctx: AudioContext | null = null
  try {
    ctx = new AudioCtx()
    const buf = await blob.arrayBuffer()
    const audioBuffer = await ctx.decodeAudioData(buf.slice(0))
    const channel = audioBuffer.getChannelData(0)
    const step = Math.max(1, Math.floor(channel.length / WAVEFORM_BARS))
    const peaks: number[] = []
    let maxPeak = 0.01
    for (let i = 0; i < WAVEFORM_BARS; i++) {
      let peak = 0
      const start = i * step
      const end = Math.min(channel.length, start + step)
      for (let j = start; j < end; j += Math.max(1, Math.floor((end - start) / 64))) {
        const val = Math.abs(channel[j])
        if (val > peak) peak = val
      }
      if (peak > maxPeak) maxPeak = peak
      peaks.push(peak)
    }
    return peaks.map(p => Math.max(0.12, p / maxPeak))
  } catch {
    return null
  } finally {
    if (ctx && typeof ctx.close === 'function') {
      void ctx.close().catch(() => {})
    }
  }
}

export function AudioReader({
  lang,
  book,
  selectedSentence,
  selectedWordKey,
  highlights,
  lemmaMap,
  onBackToShelf,
  onAttachCues,
  onUpdatePosition,
  onSelectWord,
}: AudioReaderProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const captionInputRef = useRef<HTMLInputElement | null>(null)
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [peaks, setPeaks] = useState<number[] | null>(null)
  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(book.audioPositionSec ?? 0)
  const [duration, setDuration] = useState(book.audioDurationSec ?? 0)
  const [autoPause, setAutoPause] = useState(false)
  const [playbackRate, setPlaybackRate] = useState<number>(1)
  const [activeCueIdx, setActiveCueIdx] = useState(0)

  const autoPauseRef = useRef(autoPause)
  autoPauseRef.current = autoPause
  const activeCueIdxRef = useRef(activeCueIdx)
  activeCueIdxRef.current = activeCueIdx

  const cues = book.cues ?? []
  const cuesRef = useRef(cues)
  cuesRef.current = cues

  // Create object URL for local audio blob and compute waveform peaks
  useEffect(() => {
    if (!book.audioBlob) {
      setAudioUrl(null)
      setPeaks(null)
      return
    }
    const url = URL.createObjectURL(book.audioBlob)
    setAudioUrl(url)
    let active = true
    void computeWaveformPeaks(book.audioBlob).then(res => {
      if (active) setPeaks(res)
    })
    return () => {
      active = false
      URL.revokeObjectURL(url)
    }
  }, [book.id, book.audioBlob])

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate
    }
  }, [playbackRate])

  function handleTogglePlay() {
    const el = audioRef.current
    if (!el) return
    if (el.paused) {
      void Promise.resolve(el.play()).catch(() => {})
    } else {
      el.pause()
    }
  }

  function handleSeekBy(deltaSec: number) {
    const el = audioRef.current
    if (!el) return
    const next = Math.max(0, Math.min(duration || el.duration || 0, el.currentTime + deltaSec))
    el.currentTime = next
    setCurrentTime(next)
  }

  function handleSeekRatio(ratio: number) {
    const el = audioRef.current
    if (!el || !duration) return
    const next = Math.max(0, Math.min(duration, ratio * duration))
    el.currentTime = next
    setCurrentTime(next)
  }

  function handleSeekCue(idx: number) {
    setActiveCueIdx(idx)
    const cue = cues[idx]
    if (!cue || !audioRef.current) return
    audioRef.current.currentTime = cue.start_ms / 1000
    setCurrentTime(cue.start_ms / 1000)
    void Promise.resolve(audioRef.current.play()).catch(() => {})
  }

  function handleTimeUpdate() {
    const el = audioRef.current
    if (!el) return
    const sec = el.currentTime
    setCurrentTime(sec)
    if (cuesRef.current.length > 0) {
      const idx = findCueIndexAtMs(cuesRef.current, sec * 1000)
      if (idx !== -1 && idx !== activeCueIdxRef.current) {
        if (autoPauseRef.current) {
          el.pause()
        }
        setActiveCueIdx(idx)
      }
    }
  }

  async function handleCaptionFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const raw = await file.text()
    const parsed = parseSubtitles(raw)
    if (parsed.length > 0) {
      onAttachCues(parsed)
      setActiveCueIdx(0)
    }
  }

  function cycleSpeed() {
    const idx = SPEED_OPTIONS.indexOf(playbackRate as (typeof SPEED_OPTIONS)[number])
    setPlaybackRate(SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length])
  }

  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0

  return (
    <div className="audio-reader">
      <div className="reader-utility-bar">
        <div className="reader-breadcrumb">
          <button
            type="button"
            className="back-btn"
            aria-label={t(lang, 'backToList')}
            onClick={() => {
              audioRef.current?.pause()
              onUpdatePosition(currentTime, duration)
              onBackToShelf()
            }}
          >
            <ChevronLeftIcon />
          </button>
          <span className="epub-breadcrumb-title" lang="nl">
            {book.fileName || book.title}
          </span>
        </div>

        <div className="reader-utility-actions">
          <input
            ref={captionInputRef}
            type="file"
            accept=".srt,.vtt"
            className="sr-only-input"
            aria-label={t(lang, 'attachCaptions')}
            onChange={handleCaptionFileChange}
          />
          <button
            type="button"
            className="utility-btn"
            onClick={() => captionInputRef.current?.click()}
          >
            <span>{t(lang, 'attachCaptions')}</span>
          </button>
        </div>
      </div>

      {/* Single reused <audio> element */}
      <audio
        ref={audioRef}
        src={audioUrl ?? undefined}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false)
          onUpdatePosition(audioRef.current?.currentTime ?? currentTime, duration)
        }}
        onEnded={() => {
          setPlaying(false)
          onUpdatePosition(duration, duration)
        }}
        onLoadedMetadata={e => {
          const el = e.currentTarget
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setDuration(el.duration)
          }
          if (book.audioPositionSec && book.audioPositionSec > 0) {
            el.currentTime = book.audioPositionSec
          }
        }}
        onTimeUpdate={handleTimeUpdate}
      />

      <div className="audio-deck-card">
        {/* Interactive waveform scrubber (or fallback flat progress bar) */}
        <div
          className="waveform-scrubber"
          role="slider"
          aria-label="Audio progress"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          tabIndex={0}
          onClick={e => {
            const rect = e.currentTarget.getBoundingClientRect()
            if (rect.width > 0) {
              handleSeekRatio((e.clientX - rect.left) / rect.width)
            }
          }}
        >
          {peaks ? (
            <div className="waveform-bars">
              {peaks.map((amp, idx) => {
                const barRatio = (idx + 0.5) / peaks.length
                const filled = barRatio <= progressRatio
                return (
                  <span
                    key={idx}
                    className={`waveform-bar${filled ? ' filled' : ''}`}
                    style={{ height: `${Math.round(amp * 100)}%` }}
                  />
                )
              })}
            </div>
          ) : (
            <div className="waveform-fallback-track">
              <div
                className="waveform-fallback-fill"
                style={{ width: `${Math.round(progressRatio * 100)}%` }}
              />
            </div>
          )}
        </div>

        <div className="audio-time-row">
          <span className="mono-time">{formatDuration(currentTime) || '00:00'}</span>
          <span className="mono-time">{formatDuration(duration) || '00:00'}</span>
        </div>

        <div className="audio-controls-row">
          <button
            type="button"
            className="watch-strip-btn mono-chip"
            onClick={() => handleSeekBy(-5)}
          >
            -5s
          </button>

          <button
            type="button"
            className="audio-play-btn"
            aria-label={playing ? t(lang, 'pauseAudio') : t(lang, 'playAudio')}
            onClick={handleTogglePlay}
          >
            {playing ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
          </button>

          <button
            type="button"
            className="watch-strip-btn mono-chip"
            onClick={() => handleSeekBy(5)}
          >
            +5s
          </button>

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
        </div>
      </div>

      <div className="audio-transcript-pane">
        {cues.length === 0 ? (
          <div className="books-empty">{t(lang, 'noAudioCaptions')}</div>
        ) : (
          <div className="cue-list">
            {cues.map((cue, idx) => {
              const isCurrent = idx === activeCueIdx
              const tokens = tokenizeSentence(cue.text)
              return (
                <div key={`${cue.start_ms}-${idx}`} className={`cue-row${isCurrent ? ' current' : ''}`}>
                  <button
                    type="button"
                    className="cue-ts"
                    onClick={() => handleSeekCue(idx)}
                  >
                    {formatTimestamp(cue.start_ms)}
                  </button>
                  <div className="cue-text" lang="nl">
                    {tokens.map((tok, tokIdx) => {
                      if (tok.isWhitespace || !tok.word) {
                        return <span key={tokIdx}>{tok.raw}</span>
                      }
                      const hl = getTokenHighlight(tok.normalized, highlights, lemmaMap)
                      const isActive =
                        Boolean(tok.normalized) &&
                        tok.normalized === selectedWordKey &&
                        cue.text === selectedSentence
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
                              e.stopPropagation()
                              audioRef.current?.pause()
                              setActiveCueIdx(idx)
                              onSelectWord(tok.word, cue.text)
                            }}
                          >
                            {tok.word}
                          </span>
                          {tok.trail}
                        </span>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
