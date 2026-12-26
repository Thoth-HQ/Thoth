import { gloss } from '../i18n/messages'
import { getLearnSession, listWords } from '../api/client'
import { audioPlayer, audioTargetKey, createSilentWavDataUrl } from '../audio/player'
import type { LexicalWord, Word } from '../types/api'
import { getCachedActiveDeckId, getHomeCached, syncHomePacks } from './cache'
import { getAllCachedWords, getCachedDeckPack, getCachedProgress, isUserProgressSynced } from './packStore'

export type AudioWalkSource = 'learned' | 'favorites' | 'deck'
export type AudioWalkSpeed = 0.8 | 1 | 1.2
export type AudioWalkStage = 'idle' | 'word' | 'pause' | 'example' | 'gap'

export interface AudioWalkTrack {
  word_id: number
  lemma: string
  syllables: string | null
  article: string | null
  en: string
  zh?: string
  audio_word_url: string | null
  example: { nl: string; en: string; zh?: string; audio_url: string | null } | null
  is_favorite: boolean
}

export interface AudioWalkState {
  index: number
  status: 'idle' | 'playing' | 'paused' | 'blocked' | 'error'
  stage: AudioWalkStage
  speed: AudioWalkSpeed
  includeExamples: boolean
  loop: boolean
  activeUrl: string | null
}

export function buildAudioWalkTrack(word: LexicalWord, isFavorite: boolean): AudioWalkTrack {
  const example = word.examples.find(item => item.audio_url?.trim()) ?? word.examples[0]
  return {
    word_id: word.id, lemma: word.lemma, syllables: word.syllables, article: word.article,
    en: word.senses[0]?.en ?? '', zh: word.senses[0]?.zh, audio_word_url: word.audio_word_url?.trim() || null, is_favorite: isFavorite,
    example: example ? { nl: example.nl, en: example.en, zh: example.zh, audio_url: example.audio_url?.trim() || null } : null,
  }
}

export function sampleLocalAudioWalkTracks(userId: number, source: AudioWalkSource, limit = 50): AudioWalkTrack[] | null {
  const deckId = getCachedActiveDeckId(userId)
  const tracks: AudioWalkTrack[] = []
  if (limit <= 0) return null
  if (source === 'deck') {
    if (deckId == null) return null
    for (const word of getCachedDeckPack(userId, deckId)?.words ?? []) {
      const track = buildAudioWalkTrack(word, Boolean(getCachedProgress(userId, word.id)?.is_favorite))
      if (track) tracks.push(track)
      if (tracks.length >= limit) break
    }
  } else {
    if (!isUserProgressSynced(userId)) return null
    const candidates = getAllCachedWords(userId, deckId ?? 0).flatMap(({ word }) => {
      const progress = getCachedProgress(userId, word.id)
      if (!progress) return []
      if (source === 'favorites' ? !progress.is_favorite : progress.status !== 'learned') return []
      return [{ word, progress }]
    })
    candidates.sort(({ progress: a }, { progress: b }) =>
      Date.parse(b.updated_at) - Date.parse(a.updated_at))
    for (const { word, progress } of candidates) {
      const track = buildAudioWalkTrack(word, progress.is_favorite)
      if (track) tracks.push(track)
      if (tracks.length >= limit) break
    }
  }
  return tracks.length ? tracks : null
}

export async function loadAudioWalkTracks(userId: number, source: AudioWalkSource, limit = 50): Promise<AudioWalkTrack[]> {
  const local = sampleLocalAudioWalkTracks(userId, source, limit)
  if (local) return local
  let words: Word[]
  if (source === 'deck') {
    try {
      await syncHomePacks(await getHomeCached())
    } catch {
      // A learn session can still be available without a deck pack.
    }
    const synced = sampleLocalAudioWalkTracks(userId, source, limit)
    if (synced) return synced
    words = (await getLearnSession()).items.map(item => item.word)
  } else {
    words = (await listWords(source, { page: 1, limit })).items
  }
  return words.map(word => buildAudioWalkTrack(word, word.is_favorite))
    .filter((track): track is AudioWalkTrack => track !== null).slice(0, limit)
}

const idle = { status: 'idle', stage: 'idle', activeUrl: null } as const

export function createAudioWalkController({
  player = audioPlayer, wordPauseMs = 1200, trackGapMs = 1500,
  mediaSession = typeof navigator !== 'undefined' ? navigator.mediaSession : null,
}: {
  player?: typeof audioPlayer
  wordPauseMs?: number
  trackGapMs?: number
  mediaSession?: MediaSession | null
} = {}) {
  let tracks: AudioWalkTrack[] = []
  let state: AudioWalkState = { ...idle, index: 0, speed: 1, includeExamples: true, loop: false }
  let runId = 0
  let restartStage = false
  const listeners = new Set<(state: AudioWalkState) => void>()

  function update(patch: Partial<AudioWalkState>) {
    state = { ...state, ...patch }
    if (mediaSession) {
      const track = tracks[state.index]
      mediaSession.playbackState = state.status === 'playing' || state.status === 'paused' ? state.status : 'none'
      if (!track) mediaSession.metadata = null
      else if (patch.index !== undefined && typeof MediaMetadata !== 'undefined') {
        mediaSession.metadata = new MediaMetadata({
          title: (track.article ? track.article + ' ' : '') + track.lemma,
          artist: gloss(track), album: 'Thoth',
          artwork: [
            { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          ],
        })
      }
    }
    listeners.forEach(listener => listener(state))
  }

  function cancel() {
    restartStage = false
    runId++
    player.stop()
  }

  function stop() {
    cancel()
    update(idle)
  }

  function clampIndex(index: number) {
    return Math.max(0, Math.min(tracks.length - 1, Math.trunc(index) || 0))
  }

  function setTracks(items: AudioWalkTrack[], startIndex = 0) {
    cancel()
    tracks = items.slice()
    update({ ...idle, index: clampIndex(startIndex) })
  }

  function hasNext() {
    return state.index + 1 < tracks.length || state.loop
  }

  async function run(id: number, index: number, stage: AudioWalkStage) {
    while (id === runId && tracks.length) {
      const track = tracks[index]
      const activeUrl = stage === 'word' ? track.audio_word_url : stage === 'example' ? track.example?.audio_url ?? null : null
      const activeText = stage === 'word' ? track.lemma : stage === 'example' ? track.example?.nl ?? null : null
      const activeKey = audioTargetKey(activeUrl, activeText)
      update({ stage, status: 'playing', activeUrl: activeKey, ...(stage === 'word' ? { index } : {}) })
      if (id !== runId) return
      const result = activeKey
        ? await player.playAndWait(activeUrl, activeText ? { text: activeText } : undefined)
        : await player.playAndWait(createSilentWavDataUrl(stage === 'pause' ? wordPauseMs : trackGapMs), { rate: 1 })
      if (id !== runId) return
      if (result !== 'ended') {
        update(result === 'stopped' ? idle : { status: result })
        return
      }
      if (stage === 'word' && state.includeExamples && track.example) stage = 'pause'
      else if (stage === 'pause' && state.includeExamples && track.example) stage = 'example'
      else if (!hasNext()) {
        update(idle)
        return
      } else if (stage === 'gap') {
        index = (index + 1) % tracks.length
        stage = 'word'
      } else stage = 'gap'
    }
  }

  function play(startIndex = state.index) {
    if (!tracks.length) return
    cancel()
    void run(runId, clampIndex(startIndex), 'word')
  }

  function pause() {
    if (state.status !== 'playing') return
    player.pause()
    // A pending play() cannot be paused until the browser has started the clip.
    if (player.getState().status === 'idle') {
      cancel()
      restartStage = true
    }
    update({ status: 'paused' })
  }

  async function resume() {
    if (state.status !== 'paused') return
    if (restartStage) {
      restartStage = false
      void run(runId, state.index, state.stage)
      return
    }
    const id = runId
    if (await player.resume() && id === runId && state.status === 'paused') update({ status: 'playing' })
  }

  function next() {
    if (hasNext()) play((state.index + 1) % tracks.length)
    else stop()
  }

  function prev() {
    play(state.index === 0 && state.loop ? tracks.length - 1 : state.index - 1)
  }

  function startOrResume() {
    if (state.status === 'paused') return resume()
    if (state.status !== 'playing') play()
  }

  const handlers = { play: startOrResume, pause, previoustrack: prev, nexttrack: next, stop }
  function bindActions(enabled: boolean) {
    for (const action of Object.keys(handlers) as (keyof typeof handlers)[]) {
      try {
        mediaSession?.setActionHandler(action, enabled ? handlers[action] : null)
      } catch {
        // Browsers may support only a subset of transport actions.
      }
    }
  }
  bindActions(true)

  return {
    subscribe(listener: (state: AudioWalkState) => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getState: () => state,
    getTracks: () => tracks,
    setTracks, play, pause, resume, next, prev, stop,
    togglePlay: () => state.status === 'playing' ? pause() : startOrResume(),
    replayCurrent: () => play(),
    setSpeed(speed: AudioWalkSpeed) {
      player.setPlaybackRate(speed)
      update({ speed })
    },
    setIncludeExamples: (includeExamples: boolean) => update({ includeExamples }),
    setLoop: (loop: boolean) => update({ loop }),
    setFavorite(wordId: number, isFavorite: boolean) {
      tracks = tracks.map(track => track.word_id === wordId ? { ...track, is_favorite: isFavorite } : track)
      update({})
    },
    dispose() {
      stop()
      player.setPlaybackRate(1)
      bindActions(false)
      if (mediaSession) mediaSession.metadata = null
      listeners.clear()
    },
  }
}
