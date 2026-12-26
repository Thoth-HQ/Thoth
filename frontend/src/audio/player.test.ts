import { expect, it, vi } from 'vitest'
import { audioTargetKey, createAudioPlayer, createSilentWavDataUrl } from './player'

function setup() {
  const element = {
    playbackRate: 1, src: '', currentTime: 9, ended: false, error: null as MediaError | null,
    onended: null as (() => void) | null, onerror: null as (() => void) | null,
    pause: vi.fn(), play: vi.fn(async () => {}),
  }
  const factory = vi.fn(() => element as unknown as HTMLAudioElement)
  const player = createAudioPlayer(factory)
  return { element, factory, player }
}

const idle = { status: 'idle', currentUrl: null }

it.each(['AbortError', 'NotAllowedError'])('unlocks synchronously and ignores %s', async name => {
  const { element, factory, player } = setup()
  element.play.mockRejectedValueOnce(new DOMException('', name))
  player.unlock()
  expect(element.src).toMatch(/^data:audio\/wav;base64,UklGR/)
  expect(element.play).toHaveBeenCalledOnce()
  expect(player.getState()).toEqual(idle)
  await player.play('one')
  element.currentTime = 3
  await player.play('two')
  expect(factory).toHaveBeenCalledOnce()
  expect(element.pause).toHaveBeenCalledTimes(2)
  expect(element.currentTime).toBe(0)
  expect(element.src).toBe('two')
  expect(player.getState()).toEqual({ status: 'playing', currentUrl: 'two' })
})

it.each([['NotAllowedError', 'blocked'], ['NotSupportedError', 'error']])('reports %s and allows retry', async (name, status) => {
  const { element, player } = setup()
  element.play.mockRejectedValueOnce(new DOMException('', name))
  await player.play('url')
  expect(player.getState()).toEqual({ status, currentUrl: 'url' })
  await player.play('url')
  expect(player.getState().status).toBe('playing')
  element.error = {} as MediaError
  element.onerror!()
  expect(player.getState()).toEqual({ status: 'error', currentUrl: 'url' })
})

it('publishes playing and ended, then stops notifying after unsubscribe', async () => {
  const { element, player } = setup()
  const listener = vi.fn()
  const unsubscribe = player.subscribe(listener)
  await player.play('url')
  expect(listener).toHaveBeenCalledWith({ status: 'playing', currentUrl: 'url' })
  element.ended = true
  element.onended!()
  expect(listener).toHaveBeenLastCalledWith(idle)
  unsubscribe()
  await player.play('next')
  player.stop()
  expect(player.getState()).toEqual(idle)
  expect(listener).toHaveBeenCalledTimes(2)
})

it('rejects stale callbacks and queued media events during rapid switches', async () => {
  const { element, player } = setup()
  let reject!: (reason: Error) => void
  element.play.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  const old = player.play('one')
  const ended = element.onended!
  const error = element.onerror!
  await player.play('two')
  element.onended!()
  element.onerror!()
  element.ended = true
  element.error = {} as MediaError
  ended()
  error()
  reject(new DOMException('', 'NotAllowedError'))
  await old
  expect(player.getState()).toEqual({ status: 'playing', currentUrl: 'two' })
})

it('stops pending playback even when the media element rejects seeking', async () => {
  const { player, element } = setup()
  const waiting = player.playAndWait('broken')
  await Promise.resolve()
  Object.defineProperty(element, 'currentTime', {
    set() { throw new DOMException('Cannot seek', 'InvalidStateError') },
  })
  player.stop()
  expect(await waiting).toBe('stopped')
  expect(player.getState()).toEqual(idle)
  expect(element.onended).toBeNull()
  expect(element.onerror).toBeNull()
})

it('ignores a pending play completing after stop', async () => {
  const { player } = setup()
  await player.play('previous')
  const pending = player.play('one')
  expect(player.getState()).toEqual(idle)
  player.stop()
  await pending
  expect(player.getState()).toEqual(idle)
})

it('clamps rates and preserves the stored speed across a temporary override', async () => {
  const { element, player, factory } = setup()
  player.setPlaybackRate(3)
  expect(player.getPlaybackRate()).toBe(2)
  expect(factory).not.toHaveBeenCalled()
  await player.play('one')
  expect(element.playbackRate).toBe(2)
  player.setPlaybackRate(0)
  expect(element.playbackRate).toBe(0.5)
  const waiting = player.playAndWait('two', { rate: 1 })
  expect(element.playbackRate).toBe(1)
  expect(player.getPlaybackRate()).toBe(0.5)
  player.stop()
  expect(await waiting).toBe('stopped')
  player.setPlaybackRate(NaN)
  expect(player.getPlaybackRate()).toBe(1)
  expect(factory).toHaveBeenCalledOnce()
})

it('keeps position, handlers and clip rate through pause and resume', async () => {
  const { element, player } = setup()
  expect(await player.resume()).toBe(false)
  const waiting = player.playAndWait('url', { rate: 1.2 })
  await Promise.resolve()
  const ended = element.onended
  element.currentTime = 4
  player.pause()
  expect(player.getState()).toEqual({ status: 'paused', currentUrl: 'url' })
  expect(element.currentTime).toBe(4)
  expect(element.onended).toBe(ended)
  element.playbackRate = 1
  expect(await player.resume()).toBe(true)
  expect(element.playbackRate).toBe(1.2)
  expect(player.getState().status).toBe('playing')
  element.ended = true
  element.onended!()
  expect(await waiting).toBe('ended')
  expect(player.getState()).toEqual(idle)
})

it.each(['stop', 'unlock', 'play', 'playAndWait'] as const)('settles pending playback on %s', async action => {
  const { player, element } = setup()
  element.play.mockImplementationOnce(() => new Promise(() => {}))
  const waiting = player.playAndWait('old')
  void player[action]('new')
  expect(await waiting).toBe('stopped')
  player.stop()
})

it.each([['NotAllowedError', 'blocked'], ['NotSupportedError', 'error']])('settles %s at start and resume', async (name, status) => {
  const { player, element } = setup()
  element.play.mockRejectedValueOnce(new DOMException('', name))
  expect(await player.playAndWait('one')).toBe(status)
  const waiting = player.playAndWait('two')
  await Promise.resolve()
  player.pause()
  element.play.mockRejectedValueOnce(new DOMException('', name))
  expect(await player.resume()).toBe(false)
  expect(await waiting).toBe(status)
  expect(player.getState()).toEqual({ status, currentUrl: 'two' })
})

it('settles a media error while waiting', async () => {
  const { player, element } = setup()
  const waiting = player.playAndWait('url')
  element.error = {} as MediaError
  element.onerror!()
  expect(await waiting).toBe('error')
})

it.each([[1, 800], [1200, 9600], [6000, 40000]])('encodes clamped PCM silence for %i ms', (ms, size) => {
  const url = createSilentWavDataUrl(ms)
  expect(createSilentWavDataUrl(ms)).toBe(url)
  const wav = Buffer.from(url.split(',')[1], 'base64')
  expect(wav.length).toBe(size + 44)
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
  expect(wav.readUInt32LE(4)).toBe(size + 36)
  expect(wav.toString('ascii', 8, 16)).toBe('WAVEfmt ')
  expect(wav.readUInt32LE(16)).toBe(16)
  expect([20, 22, 32, 34].map(i => wav.readUInt16LE(i))).toEqual([1, 1, 1, 8])
  expect(wav.readUInt32LE(24)).toBe(8000)
  expect(wav.readUInt32LE(28)).toBe(8000)
  expect(wav.toString('ascii', 36, 40)).toBe('data')
  expect(wav.readUInt32LE(40)).toBe(size)
  expect(wav.subarray(44).every(sample => sample === 128)).toBe(true)
})

function setupFallback(options: {
  voices?: Partial<SpeechSynthesisVoice>[]
  lookupServerTts?: (word: string) => Promise<{ audio_url: string; available: boolean }>
  voiceWaitMs?: number
} = {}) {
  const element = {
    playbackRate: 1, src: '', currentTime: 0, ended: false, error: null as MediaError | null,
    onended: null as (() => void) | null, onerror: null as (() => void) | null,
    pause: vi.fn(), play: vi.fn(async () => {}),
  }
  const utterances: Array<{
    text: string; lang: string; voice: SpeechSynthesisVoice | null; rate: number
    onend: (() => void) | null; onerror: ((event: unknown) => void) | null
  }> = []
  let voiceList = (options.voices ?? []).map(v => ({
    lang: 'en-US', localService: false, default: false, name: v.lang ?? 'voice', voiceURI: v.lang ?? 'voice', ...v,
  } as SpeechSynthesisVoice))
  const listeners = new Set<() => void>()
  const synth = {
    speaking: false, pending: false, paused: false, onvoiceschanged: null as (() => void) | null,
    getVoices: vi.fn(() => voiceList),
    speak: vi.fn((u: typeof utterances[number]) => { synth.speaking = true; utterances.push(u) }),
    cancel: vi.fn(() => { synth.speaking = false; synth.pending = false }),
    pause: vi.fn(), resume: vi.fn(),
    addEventListener: vi.fn((type: string, fn: () => void) => { if (type === 'voiceschanged') listeners.add(fn) }),
    removeEventListener: vi.fn((type: string, fn: () => void) => { if (type === 'voiceschanged') listeners.delete(fn) }),
  }
  const emitVoices = (next: Partial<SpeechSynthesisVoice>[]) => {
    voiceList = next.map(v => ({
      lang: 'en-US', localService: false, default: false, name: v.lang ?? 'voice', voiceURI: v.lang ?? 'voice', ...v,
    } as SpeechSynthesisVoice))
    listeners.forEach(fn => fn())
  }
  const lookupServerTts = options.lookupServerTts ? vi.fn(options.lookupServerTts) : vi.fn(async () => ({ audio_url: '', available: false }))
  const player = createAudioPlayer(() => element as unknown as HTMLAudioElement, {
    speechSynthesis: synth as unknown as SpeechSynthesis,
    createUtterance: text => ({ text, lang: '', voice: null, rate: 1, onend: null, onerror: null } as unknown as SpeechSynthesisUtterance),
    lookupServerTts,
    voiceWaitMs: options.voiceWaitMs ?? 50,
  })
  return { element, synth, utterances, lookupServerTts, emitVoices, player }
}

it('builds stable audio target keys for URL and TTS fallbacks', () => {
  expect(audioTargetKey('/audio/fiets.mp3', 'fiets')).toBe('/audio/fiets.mp3')
  expect(audioTargetKey('  ', 'fiets')).toBe('tts:fiets')
  expect(audioTargetKey(null, '  ')).toBeNull()
})

it('falls back from missing or failed MP3 to local nl-NL voice before calling server TTS', async () => {
  const { player, element, synth, utterances, lookupServerTts } = setupFallback({
    voices: [
      { lang: 'en-US', localService: true, default: true },
      { lang: 'nl-BE', localService: true, default: true },
      { lang: 'nl-NL', localService: false, default: true, name: 'remote' },
      { lang: 'nl-NL', localService: true, default: false, name: 'local' },
    ],
  })
  await player.play(null, { text: 'fiets' })
  expect(lookupServerTts).not.toHaveBeenCalled()
  expect(synth.speak).toHaveBeenCalledOnce()
  expect(utterances[0].voice?.name).toBe('local')
  expect(player.getState()).toEqual({ status: 'playing', currentUrl: 'tts:fiets' })
  utterances[0].onend?.()
  expect(player.getState()).toEqual(idle)

  element.play.mockRejectedValueOnce(new DOMException('', 'NotSupportedError'))
  await player.play('/missing.mp3', { text: 'huis' })
  await Promise.resolve()
  expect(lookupServerTts).not.toHaveBeenCalled()
  expect(synth.speak).toHaveBeenCalledTimes(2)
  expect(player.getState()).toEqual({ status: 'playing', currentUrl: '/missing.mp3' })
})

it('uses nl-* when nl-NL is absent, skips non-Dutch voices, and prevents duplicate failed server URLs', async () => {
  const belgian = setupFallback({ voices: [{ lang: 'nl_BE', localService: true }] })
  await belgian.player.play(null, { text: 'appel' })
  expect(belgian.synth.speak).toHaveBeenCalledOnce()
  expect(belgian.lookupServerTts).not.toHaveBeenCalled()

  const englishOnly = setupFallback({
    voices: [{ lang: 'en-US', localService: true, default: true }, { lang: 'de-DE', localService: true }],
    lookupServerTts: async () => ({ audio_url: '/audio/lookup/fiets.mp3', available: true }),
  })
  await englishOnly.player.play(null, { text: 'fiets' })
  expect(englishOnly.synth.speak).not.toHaveBeenCalled()
  expect(englishOnly.lookupServerTts).toHaveBeenCalledWith('fiets')
  expect(englishOnly.element.src).toBe('/audio/lookup/fiets.mp3')
  expect(englishOnly.player.getState()).toEqual({ status: 'playing', currentUrl: 'tts:fiets' })

  const sameUrl = setupFallback({
    voices: [{ lang: 'en-US' }],
    lookupServerTts: async () => ({ audio_url: '/bad.mp3', available: true }),
  })
  sameUrl.element.play.mockRejectedValueOnce(new DOMException('', 'NotSupportedError'))
  await sameUrl.player.play('/bad.mp3', { text: 'fiets' })
  await Promise.resolve()
  await Promise.resolve()
  expect(sameUrl.lookupServerTts).toHaveBeenCalledOnce()
  expect(sameUrl.element.play).toHaveBeenCalledOnce()
  expect(sameUrl.player.getState()).toEqual({ status: 'error', currentUrl: '/bad.mp3' })

  const tooLong = setupFallback({ voices: [{ lang: 'en-US' }] })
  await tooLong.player.play(null, { text: 'a'.repeat(301) })
  expect(tooLong.lookupServerTts).not.toHaveBeenCalled()
  expect(tooLong.player.getState()).toEqual({ status: 'error', currentUrl: 'tts:' + 'a'.repeat(301) })
})

it('waits briefly for async voiceschanged and preserves NotAllowedError as blocked', async () => {
  const asyncVoices = setupFallback({ voices: [], voiceWaitMs: 200 })
  const pending = asyncVoices.player.play(null, { text: 'trein' })
  queueMicrotask(() => asyncVoices.emitVoices([{ lang: 'nl-NL', localService: true }]))
  await pending
  expect(asyncVoices.synth.speak).toHaveBeenCalledOnce()
  expect(asyncVoices.lookupServerTts).not.toHaveBeenCalled()

  const blocked = setupFallback({ voices: [{ lang: 'nl-NL', localService: true }] })
  blocked.element.play.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'))
  expect(await blocked.player.playAndWait('/audio/fiets.mp3', { text: 'fiets' })).toBe('blocked')
  expect(blocked.synth.speak).not.toHaveBeenCalled()
  expect(blocked.lookupServerTts).not.toHaveBeenCalled()
  expect(blocked.player.getState()).toEqual({ status: 'blocked', currentUrl: '/audio/fiets.mp3' })
})

it('cancels active SpeechSynthesis on switch, stop, and pause, and restarts on resume', async () => {
  const { player, synth, utterances } = setupFallback({ voices: [{ lang: 'nl-NL', localService: true }] })
  const waiting = player.playAndWait(null, { text: 'fiets', rate: 1.2 })
  await Promise.resolve()
  expect(player.getState()).toEqual({ status: 'playing', currentUrl: 'tts:fiets' })
  player.pause()
  expect(synth.cancel).toHaveBeenCalledTimes(1)
  expect(player.getState()).toEqual({ status: 'paused', currentUrl: 'tts:fiets' })
  expect(await player.resume()).toBe(true)
  expect(synth.speak).toHaveBeenCalledTimes(2)
  utterances[0].onend?.()
  expect(player.getState()).toEqual({ status: 'playing', currentUrl: 'tts:fiets' })
  synth.speaking = false
  utterances[1].onend?.()
  expect(await waiting).toBe('ended')
  expect(player.getState()).toEqual(idle)

  const second = player.playAndWait(null, { text: 'huis' })
  await Promise.resolve()
  player.stop()
  expect(synth.cancel).toHaveBeenCalledTimes(2)
  expect(await second).toBe('stopped')
})
