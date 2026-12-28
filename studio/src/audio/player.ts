import { lookupAudio } from '../api/client.ts'

const SILENCE_WAV =
  'data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YaAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA'

export type AudioStatus = 'idle' | 'playing' | 'error'

export interface AudioState {
  status: AudioStatus
  currentKey: string | null
}

const IDLE: AudioState = { status: 'idle', currentKey: null }

export interface PlayOptions {
  text?: string
  allowServerTts?: boolean
}

export interface AudioPlayerDeps {
  speechSynthesis?: SpeechSynthesis | null
  createUtterance?: (text: string) => SpeechSynthesisUtterance
  lookupServerTts?: (word: string) => Promise<{ audio_url: string; available: boolean }>
  voiceWaitMs?: number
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

export function createStudioAudioPlayer(
  factory: () => HTMLAudioElement = () => new Audio(),
  deps: AudioPlayerDeps = {},
) {
  let audio: HTMLAudioElement | undefined
  let unlocked = false
  let sequence = 0
  let state: AudioState = IDLE
  let activeUtterance: SpeechSynthesisUtterance | undefined
  const listeners = new Set<(next: AudioState) => void>()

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
    if (activeUtterance) {
      activeUtterance.onend = null
      activeUtterance.onerror = null
      activeUtterance = undefined
    }
    const synth = getSynth()
    if (synth && (synth.speaking || synth.pending)) {
      try { synth.cancel() } catch { /* ignore */ }
    }
  }

  function reset() {
    sequence++
    cancelSpeech()
    if (!audio) return
    audio.onended = null
    audio.onerror = null
    audio.pause()
    try { audio.currentTime = 0 } catch { /* ignore */ }
  }

  function stop() {
    reset()
    publish(IDLE)
  }

  function unlock() {
    if (unlocked) return
    unlocked = true
    try {
      const element = audio ??= factory()
      element.src = SILENCE_WAV
      void Promise.resolve(element.play()).catch(() => {})
    } catch {
      // ignore unlock errors in headless environments
    }
  }

  function pickVoice(id: number, synth: SpeechSynthesis): Promise<SpeechSynthesisVoice | null> {
    let voices: SpeechSynthesisVoice[] = []
    try { voices = synth.getVoices?.() ?? [] } catch { return Promise.resolve(null) }
    const immediate = selectDutchVoice(voices)
    if (immediate || voices.length > 0) return Promise.resolve(immediate)

    const waitMs = deps.voiceWaitMs ?? 200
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
        try { updated = synth.getVoices?.() ?? [] } catch { /* ignore */ }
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
        try { updated = synth.getVoices?.() ?? [] } catch { /* ignore */ }
        finish(selectDutchVoice(updated))
      }, waitMs)
    })
  }

  async function playUrl(
    id: number,
    key: string,
    targetUrl: string,
    triedUrls: Set<string>,
    onFailure: () => void,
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
      try { element.currentTime = 0 } catch { /* ignore */ }
      onFailure()
    }
    element.onended = () => {
      if (sequence !== id) return
      reset()
      publish(IDLE)
    }
    element.onerror = () => {
      handleFailure()
    }
    try {
      element.src = targetUrl
      await element.play()
    } catch (error) {
      if (sequence !== id) return
      if (isNotAllowedError(error)) {
        reset()
        publish({ status: 'error', currentKey: key })
        return
      }
      handleFailure()
      return
    }
    if (!failed && sequence === id) {
      publish({ status: 'playing', currentKey: key })
    }
  }

  async function tryServerTts(
    id: number,
    key: string,
    text: string,
    allowServerTts: boolean,
    triedUrls: Set<string>,
  ) {
    if (sequence !== id) return
    if (!allowServerTts || !deps.lookupServerTts || [...text].length > 300) {
      publish({ status: 'error', currentKey: key })
      return
    }
    try {
      const result = await deps.lookupServerTts(text)
      if (sequence !== id) return
      const nextUrl = result.available ? result.audio_url?.trim() || '' : ''
      if (!nextUrl || triedUrls.has(nextUrl)) {
        publish({ status: 'error', currentKey: key })
        return
      }
      await playUrl(id, key, nextUrl, triedUrls, () => {
        if (sequence === id) publish({ status: 'error', currentKey: key })
      })
    } catch {
      if (sequence === id) publish({ status: 'error', currentKey: key })
    }
  }

  async function fallback(
    id: number,
    key: string,
    text: string,
    allowServerTts: boolean,
    triedUrls: Set<string>,
  ) {
    if (sequence !== id) return
    if (!text) {
      publish({ status: 'error', currentKey: key })
      return
    }
    const synth = getSynth()
    if (synth) {
      const voice = await pickVoice(id, synth)
      if (sequence !== id) return
      if (voice) {
        const utterance = makeUtterance(text)
        if (utterance) {
          utterance.lang = voice.lang || 'nl-NL'
          utterance.voice = voice
          activeUtterance = utterance
          let settled = false
          utterance.onend = () => {
            if (settled || sequence !== id) return
            settled = true
            activeUtterance = undefined
            publish(IDLE)
          }
          utterance.onerror = () => {
            if (settled || sequence !== id) return
            settled = true
            activeUtterance = undefined
            void tryServerTts(id, key, text, allowServerTts, triedUrls)
          }
          try {
            publish({ status: 'playing', currentKey: key })
            synth.speak(utterance)
            return
          } catch {
            settled = true
            activeUtterance = undefined
          }
        }
      }
    }
    await tryServerTts(id, key, text, allowServerTts, triedUrls)
  }

  async function play(url: string | null | undefined, options: PlayOptions = {}) {
    const cleanUrl = url?.trim() || ''
    const cleanText = options.text?.trim() || ''
    const key = cleanUrl || (cleanText ? `tts:${cleanText}` : '')
    if (!key) return
    reset()
    const id = sequence
    const allowServerTts = options.allowServerTts !== false
    const triedUrls = new Set<string>()
    if (cleanUrl) {
      await playUrl(id, key, cleanUrl, triedUrls, () => {
        void fallback(id, key, cleanText, allowServerTts, triedUrls)
      })
      return
    }
    await fallback(id, key, cleanText, allowServerTts, triedUrls)
  }

  return {
    unlock,
    play,
    stop,
    getState: () => state,
    subscribe(listener: (next: AudioState) => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export const studioAudio = createStudioAudioPlayer(undefined, { lookupServerTts: lookupAudio })
