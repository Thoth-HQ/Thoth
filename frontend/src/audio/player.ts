const silence = 'data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YaAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA'

export type AudioState =
  | { status: 'idle'; currentUrl: null }
  | { status: 'playing' | 'paused' | 'blocked' | 'error'; currentUrl: string }

const idle: AudioState = { status: 'idle', currentUrl: null }

export type PlayOutcome = 'ended' | 'stopped' | 'blocked' | 'error'

const silentClips = new Map<number, string>()

export function createSilentWavDataUrl(durationMs: number): string {
  const ms = Math.min(5000, Math.max(100, Math.round(durationMs) || 100))
  const cached = silentClips.get(ms)
  if (cached) return cached
  const samples = ms * 8
  const bytes = new Uint8Array(44 + samples)
  const view = new DataView(bytes.buffer)
  const tag = (offset: number, value: string) => bytes.set(new TextEncoder().encode(value), offset)
  tag(0, 'RIFF')
  view.setUint32(4, samples + 36, true)
  tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 8000, true)
  view.setUint32(28, 8000, true)
  view.setUint16(32, 1, true)
  view.setUint16(34, 8, true)
  tag(36, 'data')
  view.setUint32(40, samples, true)
  bytes.fill(0x80, 44)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  const url = 'data:audio/wav;base64,' + btoa(binary)
  silentClips.set(ms, url)
  return url
}

function clampRate(rate: number) {
  return Number.isFinite(rate) ? Math.min(2, Math.max(0.5, rate)) : 1
}

export function createAudioPlayer(factory: () => HTMLAudioElement = () => new Audio()) {
  let audio: HTMLAudioElement | undefined
  let sequence = 0
  let state: AudioState = idle
  let playbackRate = 1
  let activeRate = 1
  let pending: ((result: PlayOutcome) => void) | undefined
  const listeners = new Set<(state: AudioState) => void>()

  function publish(next: AudioState) {
    state = next
    listeners.forEach(listener => listener(next))
  }

  function reset(outcome: PlayOutcome = 'stopped') {
    sequence++
    pending?.(outcome)
    pending = undefined
    if (!audio) return
    audio.onended = null
    audio.onerror = null
    audio.pause()
    try { audio.currentTime = 0 } catch {}
  }

  function stop() {
    reset()
    publish(idle)
  }

  function unlock() {
    reset()
    const element = audio ??= factory()
    element.src = silence
    void element.play().catch(() => {})
    if (state !== idle) publish(idle)
  }

  function fail(id: number, url: string, error?: unknown) {
    if (sequence !== id) return
    const status = error && typeof error === 'object' && 'name' in error && error.name === 'NotAllowedError'
      ? 'blocked' : 'error'
    reset(status)
    publish({ status, currentUrl: url })
  }

  async function start(url: string, rate: number, resolve?: (result: PlayOutcome) => void) {
    reset()
    pending = resolve
    const id = sequence
    const element = audio ??= factory()
    activeRate = clampRate(rate)
    element.onended = () => {
      if (sequence !== id || !element.ended) return
      reset('ended')
      publish(idle)
    }
    element.onerror = () => {
      if (element.error) fail(id, url)
    }
    try {
      element.playbackRate = activeRate
      element.src = url
      element.playbackRate = activeRate
      const playback = element.play()
      if (sequence === id && state !== idle) publish(idle)
      await playback
    } catch (error) {
      fail(id, url, error)
      return
    }
    if (sequence === id) publish({ status: 'playing', currentUrl: url })
  }

  function playAndWait(url: string, options?: { rate?: number }) {
    return new Promise<PlayOutcome>(resolve => {
      void start(url, options?.rate ?? playbackRate, resolve)
    })
  }

  function pause() {
    if (!audio || state.status !== 'playing') return
    audio.pause()
    publish({ status: 'paused', currentUrl: state.currentUrl })
  }

  async function resume() {
    if (!audio || state.status !== 'paused') return false
    const id = sequence
    const url = state.currentUrl
    try {
      audio.playbackRate = activeRate
      await audio.play()
    } catch (error) {
      fail(id, url, error)
      return false
    }
    if (sequence !== id) return false
    publish({ status: 'playing', currentUrl: url })
    return true
  }

  return {
    unlock, play: (url: string) => start(url, playbackRate), stop, pause, resume, playAndWait,
    setPlaybackRate(rate: number) {
      activeRate = playbackRate = clampRate(rate)
      if (audio) audio.playbackRate = playbackRate
    },
    getPlaybackRate: () => playbackRate,
    getState: () => state,
    subscribe(listener: (state: AudioState) => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export const audioPlayer = createAudioPlayer()
