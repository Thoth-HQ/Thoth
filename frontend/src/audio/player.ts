const silence = 'data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YaAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA'

export type AudioState =
  | { status: 'idle'; currentUrl: null }
  | { status: 'playing' | 'blocked' | 'error'; currentUrl: string }

const idle: AudioState = { status: 'idle', currentUrl: null }

export function createAudioPlayer(factory: () => HTMLAudioElement = () => new Audio()) {
  let audio: HTMLAudioElement | undefined
  let sequence = 0
  let state: AudioState = idle
  const listeners = new Set<(state: AudioState) => void>()

  function publish(next: AudioState) {
    state = next
    listeners.forEach(listener => listener(next))
  }

  function reset() {
    sequence++
    if (!audio) return
    audio.onended = null
    audio.onerror = null
    audio.pause()
    audio.currentTime = 0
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

  async function play(url: string) {
    reset()
    const id = sequence
    const element = audio ??= factory()
    function fail(blocked: boolean) {
      if (sequence !== id) return
      sequence++
      publish({ status: blocked ? 'blocked' : 'error', currentUrl: url })
    }
    element.onended = () => {
      if (sequence === id && element.ended) stop()
    }
    element.onerror = () => {
      if (element.error) fail(false)
    }
    try {
      element.src = url
      const playback = element.play()
      if (state !== idle) publish(idle)
      await playback
    } catch (error) {
      fail(typeof error === 'object' && error !== null && 'name' in error && error.name === 'NotAllowedError')
      return
    }
    if (sequence === id) publish({ status: 'playing', currentUrl: url })
  }

  return {
    unlock, play, stop,
    getState: () => state,
    subscribe(listener: (state: AudioState) => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export const audioPlayer = createAudioPlayer()
