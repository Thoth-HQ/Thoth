import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getLearnSession, listWords } from '../api/client'
import { createAudioPlayer, createSilentWavDataUrl } from '../audio/player'
import type { DeckPack, LearnSessionResult, ProgressItem, Word, WordListResult } from '../types/api'
import { getCachedActiveDeckId, getHomeCached, syncHomePacks } from './cache'
import { getAllCachedWords, getCachedDeckPack, getCachedProgress, isUserProgressSynced } from './packStore'
import { buildAudioWalkTrack, createAudioWalkController, loadAudioWalkTracks, sampleLocalAudioWalkTracks } from './audioWalk'

vi.mock('../api/client', () => ({ getLearnSession: vi.fn(), listWords: vi.fn() }))
vi.mock('./cache', () => ({ getCachedActiveDeckId: vi.fn(), getHomeCached: vi.fn(), syncHomePacks: vi.fn() }))
vi.mock('./packStore', () => ({
  getAllCachedWords: vi.fn(), getCachedDeckPack: vi.fn(), getCachedProgress: vi.fn(), isUserProgressSynced: vi.fn(),
}))

function word(id: number) {
  return {
    id, lemma: 'fiets' + id, article: 'de', syllables: null, senses: [{ en: 'bike' }],
    audio_word_url: 'w' + id, is_favorite: true,
    examples: [{ audio_url: ' ' }, { nl: 'Een fiets', en: 'A bike', audio_url: 'e' + id }],
  } as Word
}

const words = [1, 2, 3, 4].map(word)
const pack: DeckPack = {
  schema_version: 1, deck_id: 7, slug: 'test', content_version: 1,
  word_ids: words.map(w => w.id), sections: {}, words,
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(getCachedActiveDeckId).mockReturnValue(7)
  vi.mocked(getAllCachedWords).mockReturnValue(words.map(word => ({ word, sameDeck: true })))
  vi.mocked(getCachedProgress).mockImplementation((_, id) => ({
    status: id === 4 ? 'new' : 'learned', is_favorite: id % 2 === 0,
    consecutive_lapses: id === 1 ? 4 : 2, updated_at: '2026-01-0' + id,
  } as ProgressItem))
})
afterEach(() => vi.unstubAllGlobals())

it('requires word audio and selects the first voiced example', () => {
  expect(buildAudioWalkTrack({ ...word(1), audio_word_url: ' ' }, false)).toBeNull()
  expect(buildAudioWalkTrack(word(1), true)).toMatchObject({
    word_id: 1, en: 'bike', is_favorite: true, example: { nl: 'Een fiets', en: 'A bike', audio_url: 'e1' },
  })
  expect(buildAudioWalkTrack({ ...word(1), examples: [], senses: [] }, false)).toMatchObject({ en: '', example: null })
})

it.each([
  ['learned', [3, 2, 1]], ['favorites', [4, 2]], ['weak', [1, 3, 2]],
] as const)('requires synced progress and orders %s', (source, ids) => {
  expect(sampleLocalAudioWalkTracks(9, source)).toBeNull()
  vi.mocked(isUserProgressSynced).mockReturnValue(true)
  expect(sampleLocalAudioWalkTracks(9, source)?.map(track => track.word_id)).toEqual(ids)
  expect(getAllCachedWords).toHaveBeenCalledWith(9, 7)
  vi.mocked(getCachedProgress).mockReturnValue(undefined)
  expect(sampleLocalAudioWalkTracks(9, source)).toBeNull()
})

it('finds a favorite beyond the first 250 active deck words', () => {
  const pool = Array.from({ length: 301 }, (_, i) => ({ word: word(i + 1), sameDeck: true }))
  vi.mocked(isUserProgressSynced).mockReturnValue(true)
  vi.mocked(getCachedProgress).mockImplementation((_, id) => id === 301 ? { is_favorite: true } as ProgressItem : undefined)
  vi.mocked(getAllCachedWords).mockReturnValue(pool)
  expect(sampleLocalAudioWalkTracks(9, 'favorites', 1)?.[0].word_id).toBe(301)
})

it('uses the active pack without network or progress sync and limits playable tracks', async () => {
  vi.mocked(getCachedDeckPack).mockReturnValue({ ...pack, words: [{ ...word(1), audio_word_url: null }, word(2), word(3)] })
  expect(await loadAudioWalkTracks(9, 'deck', 1)).toEqual([buildAudioWalkTrack(word(2), true)])
  expect(getCachedDeckPack).toHaveBeenCalledWith(9, 7)
  expect(getHomeCached).not.toHaveBeenCalled()
  expect(getLearnSession).not.toHaveBeenCalled()
})

it('retries the local deck after sync', async () => {
  vi.mocked(syncHomePacks).mockImplementation(async () => { vi.mocked(getCachedDeckPack).mockReturnValue(pack) })
  expect(await loadAudioWalkTracks(9, 'deck')).toHaveLength(4)
  expect(getLearnSession).not.toHaveBeenCalled()
})

it('falls back to the learn session when sync fails', async () => {
  vi.mocked(syncHomePacks).mockRejectedValue(new Error())
  vi.mocked(getLearnSession).mockResolvedValue({ items: [{ word: word(2) }] } as LearnSessionResult)
  expect(await loadAudioWalkTracks(9, 'deck')).toEqual([buildAudioWalkTrack(word(2), true)])
})

it.each(['weak', 'learned', 'favorites'] as const)('loads remote %s only on cache miss', async source => {
  vi.mocked(listWords).mockResolvedValue({ items: words } as WordListResult)
  expect(await loadAudioWalkTracks(9, source, 2)).toHaveLength(2)
  expect(listWords).toHaveBeenCalledWith(source, { page: 1, limit: 2 })
  vi.mocked(isUserProgressSynced).mockReturnValue(true)
  await loadAudioWalkTracks(9, source)
  expect(listWords).toHaveBeenCalledOnce()
})

const tracks = words.slice(0, 2).map(w => buildAudioWalkTrack(w, false)!)
function setup(mediaSession: MediaSession | null = null) {
  const element = {
    src: '', ended: false, playbackRate: 1, onended: null as (() => void) | null,
    play: vi.fn(async () => {}), pause: vi.fn(),
  }
  const player = createAudioPlayer(() => element as unknown as HTMLAudioElement)
  const controller = createAudioWalkController({ player, mediaSession })
  controller.setTracks(tracks)
  async function end() {
    element.ended = true
    element.onended!()
    element.ended = false
    await Promise.resolve()
    await Promise.resolve()
  }
  return { controller, player, element, end }
}

it('plays word, silence, example and gap with user speed only on speech', async () => {
  const { controller, element, end } = setup()
  controller.play()
  controller.setSpeed(1.2)
  expect(element.playbackRate).toBe(1.2)
  expect(element.src).toBe('w1')
  await end()
  expect(element.src).toBe(createSilentWavDataUrl(1200))
  expect(element.playbackRate).toBe(1)
  expect(controller.getState()).toMatchObject({ stage: 'pause', activeUrl: null })
  await end()
  expect(element.src).toBe('e1')
  expect(element.playbackRate).toBe(1.2)
  await end()
  expect(element.src).toBe(createSilentWavDataUrl(1500))
  expect(controller.getState().stage).toBe('gap')
  await end()
  expect(element.src).toBe('w2')
  expect(controller.getState().index).toBe(1)
})

it.each([true, false])('skips examples and respects loop=%s', async loop => {
  const { controller, end } = setup()
  controller.setLoop(loop)
  controller.setIncludeExamples(false)
  controller.play(1)
  await end()
  if (loop) {
    expect(controller.getState().stage).toBe('gap')
    await end()
    expect(controller.getState()).toMatchObject({ index: 0, activeUrl: 'w1' })
  } else expect(controller.getState()).toMatchObject({ status: 'idle', stage: 'idle', activeUrl: null })
})

it.each(['word', 'pause', 'example', 'gap'])('resumes at the same position in %s', async stage => {
  const { controller, end, player } = setup()
  controller.play()
  await Promise.resolve()
  const stages = ['word', 'pause', 'example', 'gap', 'word']
  const position = stages.indexOf(stage)
  for (let i = 0; i < position; i++) await end()
  controller.pause()
  expect(player.getState().status).toBe('paused')
  expect(controller.getState()).toMatchObject({ status: 'paused', stage })
  await controller.togglePlay()
  expect(controller.getState().status).toBe('playing')
  await end()
  expect(controller.getState().stage).toBe(stages[position + 1])
})

it('invalidates old runs on navigation, replay, replacement and stop', async () => {
  const { controller, element } = setup()
  controller.play()
  const stale = element.onended!
  controller.next()
  element.ended = true
  stale()
  await Promise.resolve()
  expect(controller.getState().activeUrl).toBe('w2')
  controller.prev()
  controller.replayCurrent()
  await Promise.resolve()
  expect(controller.getState().activeUrl).toBe('w1')
  controller.setTracks([tracks[1]])
  await Promise.resolve()
  expect(controller.getState().status).toBe('idle')
  controller.play()
  controller.stop()
  await Promise.resolve()
  expect(controller.getState().status).toBe('idle')
})

it.each([['NotAllowedError', 'blocked'], ['NotSupportedError', 'error']])('retains failed example on %s', async (name, status) => {
  const { controller, element, end } = setup()
  controller.play()
  await end()
  element.play.mockRejectedValueOnce(new DOMException('', name))
  await end()
  await Promise.resolve()
  expect(controller.getState()).toMatchObject({ stage: 'example', activeUrl: 'e1', status })
})

it('syncs metadata and transport actions and clears all handlers on disposal', async () => {
  vi.stubGlobal('MediaMetadata', class { constructor(data: MediaMetadataInit) { Object.assign(this, data) } })
  const actions = new Map<string, (() => void) | null>()
  const session = { setActionHandler: (name: string, handler: (() => void) | null) => actions.set(name, handler) } as unknown as MediaSession
  const { controller, player } = setup(session)
  controller.setSpeed(0.8)
  actions.get('play')!()
  await Promise.resolve()
  expect(session.metadata).toMatchObject({ title: 'de fiets1', artist: 'bike', album: 'Thoth' })
  expect(session.metadata?.artwork).toHaveLength(2)
  expect(session.playbackState).toBe('playing')
  actions.get('pause')!()
  expect(session.playbackState).toBe('paused')
  actions.get('nexttrack')!()
  expect(session.metadata?.title).toBe('de fiets2')
  actions.get('previoustrack')!()
  expect(session.metadata?.title).toBe('de fiets1')
  actions.get('stop')!()
  expect(session.playbackState).toBe('none')
  controller.dispose()
  expect([...actions.values()]).toEqual([null, null, null, null, null])
  expect(session.metadata).toBeNull()
  expect(player.getPlaybackRate()).toBe(1)
})

it('cancels a pending start when paused immediately and restarts the same clip', async () => {
  const { controller, player, element } = setup()
  controller.play()
  controller.pause()
  await Promise.resolve()
  expect(controller.getState().status).toBe('paused')
  expect(player.getState().status).toBe('idle')
  await controller.resume()
  expect(element.src).toBe('w1')
  expect(player.getState().status).toBe('playing')
})
