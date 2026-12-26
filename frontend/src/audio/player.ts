import { lookupAudio } from '../api/client'

const silence = 'data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YaAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA'

export type AudioState =
  | { status: 'idle'; currentUrl: null }
  | { status: 'playing' | 'paused' | 'blocked' | 'error'; currentUrl: string }

const idle: AudioState = { status: 'idle', currentUrl: null }

export type PlayOutcome = 'ended' | 'stopped' | 'blocked' | 'error'

export interface PlayOptions {
  text?: string
  rate?: number
  allowServerTts?: boolean
}

export interface AudioPlayerDeps {
  speechSynthesis?: SpeechSynthesis | null
  createUtterance?: (text: string) => SpeechSynthesisUtterance
  lookupServerTts?: (word: string) => Promise<{ audio_url: string; available: boolean }>
  voiceWaitMs?: number
}

export function audioTargetKey(url?: string | null, text?: string | null): string | null {
  const cleanUrl = url?.trim()
  if (cleanUrl) return cleanUrl
  const cleanText = text?.trim()
  return cleanText ? 'tts:' + cleanText : null
}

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

function isNotAllowedError(error: unknown) {
  return Boolean(error && typeof error === 'object' && 'name' in error && error.name === 'NotAllowedError')
}

function selectDutchVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const rank = (voice: SpeechSynthesisVoice) =>
    (voice.localService ? 0 : 2) + (voice.default ? 0 : 1)
  const exact: SpeechSynthesisVoice[] = []
  const regional: SpeechSynthesisVoice[] = []
  for (const voice of voices) {
    const lang = (voice.lang || '').trim().toLowerCase().replaceAll('_', '-')
    if (lang === 'nl-nl') exact.push(voice)
    else if (lang === 'nl' || lang.startsWith('nl-')) regional.push(voice)
  }
  const pool = exact.length ? exact : regional
  if (!pool.length) return null
  return pool.slice().sort((a, b) => rank(a) - rank(b))[0]
}

type SpeechSpec = {
  key: string
  text: string
  rate: number
  voice: SpeechSynthesisVoice
  allowServerTts: boolean
  triedUrls: Set<string>
}

export function createAudioPlayer(
  factory: () => HTMLAudioElement = () => new Audio(),
  deps: AudioPlayerDeps = {},
) {
  let audio: HTMLAudioElement | undefined
  let sequence = 0
  let state: AudioState = idle
  let playbackRate = 1
  let activeRate = 1
  let pending: ((result: PlayOutcome) => void) | undefined
  let activeSpeech: SpeechSpec | undefined
  let pausedSpeech: SpeechSpec | undefined
  let activeUtterance: SpeechSynthesisUtterance | undefined
  const listeners = new Set<(state: AudioState) => void>()

  function getSynth(): SpeechSynthesis | null {
    if (deps.speechSynthesis !== undefined) return deps.speechSynthesis
    if (typeof globalThis === 'undefined' || !('speechSynthesis' in globalThis)) return null
    return globalThis.speechSynthesis ?? null
  }

  function makeUtterance(text: string): SpeechSynthesisUtterance | null {
    if (deps.createUtterance) return deps.createUtterance(text)
    if (typeof SpeechSynthesisUtterance === 'undefined') return null
    return new SpeechSynthesisUtterance(text)
  }

  function publish(next: AudioState) {
    state = next
    listeners.forEach(listener => listener(next))
  }

  function cancelSpeech() {
    const hadSpeech = Boolean(activeSpeech || pausedSpeech || activeUtterance)
    activeSpeech = undefined
    pausedSpeech = undefined
    if (activeUtterance) {
      activeUtterance.onend = null
      activeUtterance.onerror = null
      activeUtterance = undefined
    }
    const synth = getSynth()
    if (synth && (hadSpeech || synth.speaking || synth.pending)) {
      try { synth.cancel() } catch {}
    }
  }

  function reset(outcome: PlayOutcome = 'stopped') {
    sequence++
    pending?.(outcome)
    pending = undefined
    cancelSpeech()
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

  function fail(id: number, key: string, error?: unknown) {
    if (sequence !== id) return
    const status = isNotAllowedError(error) ? 'blocked' : 'error'
    reset(status)
    publish({ status, currentUrl: key })
  }

  function pickVoice(id: number, synth: SpeechSynthesis): Promise<SpeechSynthesisVoice | null> {
    let voices: SpeechSynthesisVoice[] = []
    try { voices = synth.getVoices?.() ?? [] } catch { return Promise.resolve(null) }
    const immediate = selectDutchVoice(voices)
    if (immediate || voices.length > 0) return Promise.resolve(immediate)

    const waitMs = deps.voiceWaitMs ?? 250
    if (waitMs <= 0) return Promise.resolve(null)

    return new Promise(resolve => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (voice: SpeechSynthesisVoice | null) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (typeof synth.removeEventListener === 'function') {
          synth.removeEventListener('voiceschanged', onChanged)
        } else if (synth.onvoiceschanged === onChanged) {
          synth.onvoiceschanged = null
        }
        resolve(voice)
      }
      const onChanged = () => {
        if (sequence !== id) { finish(null); return }
        let updated: SpeechSynthesisVoice[] = []
        try { updated = synth.getVoices?.() ?? [] } catch {}
        if (updated.length > 0) finish(selectDutchVoice(updated))
      }
      if (typeof synth.addEventListener === 'function') {
        synth.addEventListener('voiceschanged', onChanged)
      } else {
        synth.onvoiceschanged = onChanged
      }
      timer = setTimeout(() => {
        if (sequence !== id) { finish(null); return }
        let updated: SpeechSynthesisVoice[] = []
        try { updated = synth.getVoices?.() ?? [] } catch {}
        finish(selectDutchVoice(updated))
      }, waitMs)
    })
  }

  async function playUrl(
    id: number,
    key: string,
    targetUrl: string,
    rate: number,
    triedUrls: Set<string>,
    onLoadFailure: () => void,
  ) {
    triedUrls.add(targetUrl)
    const element = audio ??= factory()
    let failed = false
    const handleFailure = () => {
      if (failed || sequence !== id) return
      failed = true
      element.onended = null
      element.onerror = null
      element.pause()
      try { element.currentTime = 0 } catch {}
      onLoadFailure()
    }
    element.onended = () => {
      if (sequence !== id || !element.ended) return
      reset('ended')
      publish(idle)
    }
    element.onerror = () => {
      if (element.error) handleFailure()
    }
    try {
      element.playbackRate = rate
      element.src = targetUrl
      element.playbackRate = rate
      const playback = element.play()
      if (sequence === id && state !== idle) publish(idle)
      await playback
    } catch (error) {
      if (sequence !== id) return
      if (isNotAllowedError(error)) {
        fail(id, key, error)
        return
      }
      handleFailure()
      return
    }
    if (!failed && sequence === id) publish({ status: 'playing', currentUrl: key })
  }

  async function tryServerTts(
    id: number,
    key: string,
    text: string,
    rate: number,
    allowServerTts: boolean,
    triedUrls: Set<string>,
  ) {
    if (sequence !== id) return
    if (!allowServerTts || !deps.lookupServerTts || [...text].length > 300) {
      fail(id, key)
      return
    }
    try {
      const result = await deps.lookupServerTts(text)
      if (sequence !== id) return
      const nextUrl = result.available ? result.audio_url?.trim() || '' : ''
      if (!nextUrl || triedUrls.has(nextUrl)) {
        fail(id, key)
        return
      }
      await playUrl(id, key, nextUrl, rate, triedUrls, () => fail(id, key))
    } catch {
      fail(id, key)
    }
  }

  function speakDutch(id: number, spec: SpeechSpec, synth: SpeechSynthesis, onFailure: () => void) {
    const utterance = makeUtterance(spec.text)
    if (!utterance) {
      onFailure()
      return
    }
    utterance.lang = spec.voice.lang || 'nl-NL'
    utterance.voice = spec.voice
    utterance.rate = spec.rate
    activeSpeech = spec
    pausedSpeech = undefined
    activeUtterance = utterance
    let settled = false
    utterance.onend = () => {
      if (settled || sequence !== id) return
      settled = true
      activeSpeech = undefined
      activeUtterance = undefined
      reset('ended')
      publish(idle)
    }
    utterance.onerror = event => {
      if (settled || sequence !== id) return
      settled = true
      activeSpeech = undefined
      activeUtterance = undefined
      const errCode = event && typeof event === 'object' && 'error' in event ? String(event.error) : ''
      if (errCode === 'not-allowed') {
        fail(id, spec.key, { name: 'NotAllowedError' })
        return
      }
      if (errCode === 'canceled' || errCode === 'interrupted') return
      onFailure()
    }
    try {
      publish({ status: 'playing', currentUrl: spec.key })
      synth.speak(utterance)
    } catch {
      if (settled || sequence !== id) return
      settled = true
      activeSpeech = undefined
      activeUtterance = undefined
      onFailure()
    }
  }

  async function fallback(
    id: number,
    key: string,
    text: string,
    rate: number,
    allowServerTts: boolean,
    triedUrls: Set<string>,
  ) {
    if (sequence !== id) return
    if (!text) {
      fail(id, key)
      return
    }
    const synth = getSynth()
    if (synth) {
      const voice = await pickVoice(id, synth)
      if (sequence !== id) return
      if (voice) {
        const spec: SpeechSpec = { key, text, rate, voice, allowServerTts, triedUrls }
        speakDutch(id, spec, synth, () => {
          void tryServerTts(id, key, text, rate, allowServerTts, triedUrls)
        })
        return
      }
    }
    await tryServerTts(id, key, text, rate, allowServerTts, triedUrls)
  }

  async function start(url: string | null | undefined, options: PlayOptions = {}, resolve?: (result: PlayOutcome) => void) {
    const cleanUrl = url?.trim() || ''
    const cleanText = options.text?.trim() || ''
    const key = audioTargetKey(cleanUrl, cleanText)
    if (!key) {
      reset()
      publish(idle)
      resolve?.('error')
      return
    }
    reset()
    pending = resolve
    const id = sequence
    const rate = clampRate(options.rate ?? playbackRate)
    const allowServerTts = options.allowServerTts !== false
    activeRate = rate
    const triedUrls = new Set<string>()
    if (cleanUrl) {
      await playUrl(id, key, cleanUrl, rate, triedUrls, () => {
        void fallback(id, key, cleanText, rate, allowServerTts, triedUrls)
      })
      return
    }
    await fallback(id, key, cleanText, rate, allowServerTts, triedUrls)
  }

  function playAndWait(url: string | null | undefined, options?: PlayOptions) {
    return new Promise<PlayOutcome>(resolve => {
      void start(url, options, resolve)
    })
  }

  function pause() {
    if (state.status !== 'playing') return
    if (activeSpeech) {
      pausedSpeech = activeSpeech
      activeSpeech = undefined
      if (activeUtterance) {
        activeUtterance.onend = null
        activeUtterance.onerror = null
        activeUtterance = undefined
      }
      const synth = getSynth()
      if (synth) {
        try { synth.cancel() } catch {}
      }
      publish({ status: 'paused', currentUrl: state.currentUrl })
      return
    }
    if (!audio) return
    audio.pause()
    publish({ status: 'paused', currentUrl: state.currentUrl })
  }

  async function resume() {
    if (state.status !== 'paused') return false
    const id = sequence
    const key = state.currentUrl
    if (pausedSpeech) {
      const synth = getSynth()
      if (!synth) {
        fail(id, key)
        return false
      }
      const spec = pausedSpeech
      speakDutch(id, spec, synth, () => {
        void tryServerTts(id, spec.key, spec.text, spec.rate, spec.allowServerTts, spec.triedUrls)
      })
      return sequence === id && state.status !== 'paused' && state.status !== 'error' && state.status !== 'blocked'
    }
    if (!audio) return false
    try {
      audio.playbackRate = activeRate
      await audio.play()
    } catch (error) {
      fail(id, key, error)
      return false
    }
    if (sequence !== id) return false
    publish({ status: 'playing', currentUrl: key })
    return true
  }

  return {
    unlock,
    play: (url: string | null | undefined, options?: PlayOptions) => start(url, options),
    stop,
    pause,
    resume,
    playAndWait,
    setPlaybackRate(rate: number) {
      activeRate = playbackRate = clampRate(rate)
      if (audio) audio.playbackRate = playbackRate
      if (activeSpeech) activeSpeech.rate = playbackRate
      if (pausedSpeech) pausedSpeech.rate = playbackRate
    },
    getPlaybackRate: () => playbackRate,
    getState: () => state,
    subscribe(listener: (state: AudioState) => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export const audioPlayer = createAudioPlayer(undefined, { lookupServerTts: lookupAudio })
