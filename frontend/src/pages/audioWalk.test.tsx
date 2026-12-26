import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { audioPlayer, type PlayOutcome } from '../audio/player'
import { getHomeCached, setCacheUser, syncHomePacks } from '../session/cache'
import { setIDBFactoryForTest } from '../session/packStore'
import { setPreferencesUser } from '../session/preferences'
import { AudioWalkPage } from './AudioWalkPage'

const learnedWords = [
  {
    id: 1, lemma: 'fiets', syllables: null, variants: [], is_reflexive: false, ipa: null,
    pos: 'noun', poses: ['noun'], article: 'de', plural: 'fietsen', conjugations: null,
    senses: [{ pos: 'noun', nl: 'tweewieler', en: 'bicycle' }],
    examples: [{ id: 10, nl: 'Ik ga met de fiets.', target_forms: ['fiets'], en: 'I go by bike.', audio_url: '/audio/ex-fiets.mp3' }],
    collocations: null, derivatives: null, morphology: null, synonyms: null,
    audio_word_url: '/audio/fiets.mp3', status: 'learned' as const, is_favorite: false, due_at: null, reps: 1, lapses: 0,
  },
  {
    id: 2, lemma: 'huis', syllables: null, variants: [], is_reflexive: false, ipa: null,
    pos: 'noun', poses: ['noun'], article: 'het', plural: 'huizen', conjugations: null,
    senses: [{ pos: 'noun', nl: 'woning', en: 'house' }],
    examples: [],
    collocations: null, derivatives: null, morphology: null, synonyms: null,
    audio_word_url: '/audio/huis.mp3', status: 'learned' as const, is_favorite: true, due_at: null, reps: 2, lapses: 0,
  },
]

const request = vi.fn<typeof fetch>()
const audio = vi.fn<typeof fetch>()

function reply(body: unknown, status = 200) {
  request.mockResolvedValueOnce(Response.json(body, { status }))
}

beforeEach(() => {
  setCacheUser(null)
  setCacheUser(1)
  request.mockReset()
  audio.mockReset().mockImplementation(async () => new Response())
  vi.stubGlobal('fetch', (url: string, options?: RequestInit) =>
    url.startsWith('/api/') ? request(url, options) : audio(url))
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  setPreferencesUser(null)
  setPreferencesUser(1)
  audioPlayer.stop()
  audioPlayer.setPlaybackRate(1)
})

afterEach(() => {
  cleanup()
  audioPlayer.stop()
  audioPlayer.setPlaybackRate(1)
  setIDBFactoryForTest(undefined)
  setPreferencesUser(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('plays learned playlist, controls speed, examples, loop, navigation, starring, and cleans up on unmount', async () => {
  let pendingPlay: { resolve: (outcome: PlayOutcome) => void } | null = null
  const playAndWait = vi.spyOn(audioPlayer, 'playAndWait').mockImplementation(() =>
    new Promise<PlayOutcome>(resolve => { pendingPlay = { resolve } }))
  const pauseSpy = vi.spyOn(audioPlayer, 'pause').mockImplementation(() => {})
  const stopSpy = vi.spyOn(audioPlayer, 'stop').mockImplementation(() => {
    pendingPlay?.resolve('stopped')
    pendingPlay = null
  })

  reply({ items: learnedWords, total: 2, page: 1, limit: 50 })
  reply({ word_id: 1, status: 'learned', is_favorite: true })

  const { unmount } = render(<MemoryRouter><AudioWalkPage userId={1} /></MemoryRouter>)

  await screen.findByRole('heading', { name: 'fiets' })
  expect(screen.getByRole('link', { name: 'Back to Practice' })).toHaveAttribute('href', '/practice')
  expect(request.mock.calls[0][0]).toBe('/api/words?filter=learned&page=1&limit=50')
  expect(screen.getByText('1 / 2')).toBeVisible()
  expect(screen.getByText('de')).toHaveClass('text-[var(--accent-noun)]')
  expect(screen.getByText('Ik ga met de fiets.')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Play' }))
  expect(playAndWait).toHaveBeenCalledWith('/audio/fiets.mp3', { text: 'fiets' })
  expect(screen.getByRole('button', { name: 'Pause' })).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
  expect(pauseSpy).toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Play' })).toBeVisible()

  const speedButton = screen.getByRole('button', { name: 'Playback speed' })
  expect(speedButton).toHaveTextContent('1.0x')
  fireEvent.click(speedButton)
  expect(speedButton).toHaveTextContent('1.2x')
  expect(audioPlayer.getPlaybackRate()).toBe(1.2)
  fireEvent.click(speedButton)
  expect(speedButton).toHaveTextContent('0.8x')
  expect(audioPlayer.getPlaybackRate()).toBe(0.8)

  const examplesToggle = screen.getByRole('button', { name: 'Examples' })
  expect(examplesToggle).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(examplesToggle)
  expect(examplesToggle).toHaveAttribute('aria-pressed', 'false')
  expect(screen.queryByText('Ik ga met de fiets.')).toBeNull()

  const loopToggle = screen.getByRole('button', { name: 'Loop' })
  expect(loopToggle).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(loopToggle)
  expect(loopToggle).toHaveAttribute('aria-pressed', 'true')

  fireEvent.click(screen.getByLabelText('Star fiets'))
  await waitFor(() => expect(screen.getByLabelText('Unstar fiets')).toHaveAttribute('aria-pressed', 'true'))
  expect(request.mock.calls[1][0]).toBe('/api/words/1/flags')

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Next word' }))
  })
  expect(screen.getByRole('heading', { name: 'huis' })).toBeVisible()
  expect(screen.getByText('2 / 2')).toBeVisible()
  expect(playAndWait).toHaveBeenLastCalledWith('/audio/huis.mp3', { text: 'huis' })

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Previous word' }))
  })
  expect(screen.getByRole('heading', { name: 'fiets' })).toBeVisible()

  unmount()
  expect(stopSpy).toHaveBeenCalled()
  expect(audioPlayer.getPlaybackRate()).toBe(1)
})

it('offers active deck fallback when learned words are empty', async () => {
  reply({ items: [], total: 0, page: 1, limit: 50 })
  reply({ active_deck: { id: 7, slug: 'dutch-core', name: 'Core' }, today_learned: 0, learn_remaining: 2 })
  reply({ items: [{ word: learnedWords[1], choices: [] }] })

  render(<MemoryRouter><AudioWalkPage userId={1} /></MemoryRouter>)
  await screen.findByText('No learned words yet')

  fireEvent.click(screen.getByRole('button', { name: 'Listen to active deck' }))
  await screen.findByRole('heading', { name: 'huis' })
  expect(screen.getByRole('tab', { name: 'Deck' })).toHaveAttribute('aria-selected', 'true')
})

it('loads Deck source synchronously from IndexedDB pack without remote fetches', async () => {
  const store = { get: () => ({ result: undefined }), getAll: () => ({ result: [] }), index: () => store, put: () => {} }
  const db = {
    close() {},
    transaction() {
      const tx = { objectStore: () => store, oncomplete: () => {} }
      queueMicrotask(() => tx.oncomplete())
      return tx
    },
  }
  setCacheUser(null)
  setIDBFactoryForTest({
    open() {
      const req = { result: db, onsuccess: () => {} }
      queueMicrotask(() => req.onsuccess())
      return req
    },
  } as unknown as IDBFactory)
  setCacheUser(1)
  const deck = {
    id: 7, slug: 'dutch-core', name: 'Core', is_public: true, content_version: 1,
    daily_new_limit: 20, hide_article_before_answer: false,
  }
  request.mockImplementation(async url => {
    switch (url) {
      case '/api/home': return Response.json({ active_deck: deck, today_learned: 0, learn_remaining: 2 })
      case '/api/packs/manifest': return Response.json({ packs: [{ deck_id: 7, is_public: true, pack_url: '/packs/dutch-core.v1.json' }] })
      case '/api/sync/pull?since_seq=0&limit=500': return Response.json({ items: [], next_seq: 1, has_more: false })
      case '/api/sync/pull?since_seq=1&limit=500': return Response.json({ items: [], next_seq: 1, has_more: false })
      case '/api/words?filter=learned&page=1&limit=50': return Response.json({ items: learnedWords, total: 2, page: 1, limit: 50 })
      default: return Response.json({})
    }
  })
  audio.mockImplementation(async url => url === '/packs/dutch-core.v1.json'
    ? Response.json({ schema_version: 1, deck_id: 7, slug: 'dutch-core', content_version: 1, word_ids: [1, 2], sections: {}, words: learnedWords })
    : new Response())

  const summary = await getHomeCached()
  await syncHomePacks(summary)
  request.mockClear()

  render(<MemoryRouter><AudioWalkPage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'fiets' })
  request.mockClear()

  fireEvent.click(screen.getByRole('tab', { name: 'Deck' }))
  expect(screen.getByRole('heading', { name: 'fiets' })).toBeVisible()
  expect(screen.queryByText('Loading')).toBeNull()
  expect(request).not.toHaveBeenCalled()
})

it('shows an error alert when toggling favorite fails in AudioWalkPage and clears it on navigation', async () => {
  reply({ items: learnedWords, total: 2, page: 1, limit: 50 })
  reply({}, 500)

  render(<MemoryRouter><AudioWalkPage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'fiets' })

  fireEvent.click(screen.getByLabelText('Star fiets'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not update favorite. Try again.')

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Next word' }))
  })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('does not show a rejected favorite error from a previous track after advancing', async () => {
  reply({ items: learnedWords, total: 2, page: 1, limit: 50 })
  let rejectStar!: (reason: unknown) => void
  request.mockReturnValueOnce(new Promise((_, reject) => { rejectStar = reject }))

  render(<MemoryRouter><AudioWalkPage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'fiets' })

  fireEvent.click(screen.getByLabelText('Star fiets'))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Next word' }))
  })
  await screen.findByRole('heading', { name: 'huis' })

  await act(async () => {
    rejectStar(new TypeError('offline'))
    await Promise.resolve()
  })
  expect(screen.queryByRole('alert')).toBeNull()
})
