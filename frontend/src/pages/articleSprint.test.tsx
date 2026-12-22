import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { audioPlayer } from '../audio/player'
import { getHomeCached, setCacheUser, syncHomePacks } from '../session/cache'
import { setIDBFactoryForTest } from '../session/packStore'
import { setPreferencesUser, updatePreferences } from '../session/preferences'
import { ArticleSprintPage } from './ArticleSprintPage'

const items = [
  { word_id: 10, lemma: 'huis', syllables: null, article: 'het' as const, en: 'house', audio_word_url: '/audio/huis.mp3' },
  { word_id: 11, lemma: 'beweging', syllables: 'be·we·ging', article: 'de' as const, en: 'movement', audio_word_url: null },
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
  updatePreferences({ autoPlay: 'off' })
  vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => {})
  vi.spyOn(audioPlayer, 'play').mockResolvedValue()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  setIDBFactoryForTest(undefined)
  setPreferencesUser(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('shows morphological rule hints on mistakes, logs sprint idempotently, reports attempts, and stars missed words', async () => {
  const attempts: { key: string | null; body: Record<string, unknown> }[] = []
  let sprintCalls = 0
  request.mockImplementation(async (url, init) => {
    const path = String(url)
    if (path === '/api/practice/attempts') {
      attempts.push({ key: new Headers(init?.headers).get('Idempotency-Key'), body: JSON.parse(String(init?.body)) })
      return Response.json({ recorded: true, already_recorded: false, target_id: 1, skill: 'article', mistake_state: 'open' })
    }
    if (path === '/api/practice/articles?limit=30') return Response.json({ items })
    if (path === '/api/practice/sprint/finish') {
      sprintCalls++
      return Response.json({ recorded: true, study_seconds: sprintCalls === 1 ? 12 : 1, already_recorded: false })
    }
    if (path === '/api/words/11/flags') return Response.json({ word_id: 11, status: 'learned', is_favorite: true })
    return Response.json({})
  })

  render(<MemoryRouter><ArticleSprintPage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'huis' })
  expect(screen.getByRole('link', { name: 'Back to Practice' })).toHaveAttribute('href', '/practice')
  expect(request.mock.calls[0][0]).toBe('/api/practice/articles?limit=30')
  expect(screen.queryByText('het')).toBeEnabled()

  fireEvent.keyDown(window, { key: 'h' })
  await screen.findByRole('heading', { name: 'be·we·ging' })
  fireEvent.click(screen.getByRole('button', { name: 'het' }))

  await screen.findByText('Wrong article')
  await screen.findByText(/Nouns in -ing take de/)
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

  await screen.findByRole('heading', { name: '1 / 2' })
  expect(screen.getByText('50% accuracy')).toBeVisible()
  expect(screen.getByText('Best streak 1')).toBeVisible()

  await waitFor(() => expect(request.mock.calls.some(([u]) => u === '/api/practice/sprint/finish')).toBe(true))
  const finishCall = request.mock.calls.find(([u]) => u === '/api/practice/sprint/finish')!
  const finishHeaders = new Headers(finishCall[1]?.headers)
  expect(finishHeaders.get('Idempotency-Key')).toBeTruthy()
  expect(JSON.parse(String(finishCall[1]?.body))).toMatchObject({ total: 2, correct: 1 })

  expect(attempts).toHaveLength(2)
  expect(attempts[0].key).toBeTruthy()
  expect(attempts[0].body).toMatchObject({ target_kind: 'word', target_key: 'word:huis', word_id: 10, skill: 'article', exercise_type: 'choice', correct: true })
  expect(attempts[1].body).toMatchObject({ target_kind: 'word', target_key: 'word:beweging', word_id: 11, skill: 'article', exercise_type: 'choice', correct: false, error_code: 'wrong_article' })

  fireEvent.click(screen.getByLabelText('Star beweging'))
  await waitFor(() => expect(screen.getByLabelText('Unstar beweging')).toHaveAttribute('aria-pressed', 'true'))
  expect(request.mock.calls.some(([u]) => u === '/api/words/11/flags')).toBe(true)

  fireEvent.click(screen.getByRole('button', { name: 'Practice 1 again' }))
  expect(screen.getByRole('heading', { name: 'be·we·ging' })).toBeVisible()
  expect(screen.getByText('0/0')).toBeVisible()
  fireEvent.keyDown(window, { key: '1' })
  expect(screen.getByRole('heading', { name: '1 / 1' })).toBeVisible()
  expect(screen.queryByText('Missed words')).toBeNull()
  await waitFor(() => expect(sprintCalls).toBe(2))
})

it('samples sprint synchronously from local IndexedDB pack without calling /api/practice/articles', async () => {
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
    daily_new_limit: 20, daily_review_limit: 50, hide_article_before_answer: false,
  }
  const packWords = Array.from({ length: 12 }, (_, idx) => ({
    id: idx + 1,
    lemma: `woord${idx + 1}`,
    syllables: null,
    variants: [],
    article: idx % 2 === 0 ? 'de' : 'het',
    plural: null,
    ipa: null,
    pos: 'noun',
    poses: ['noun'],
    is_reflexive: false,
    conjugations: null,
    senses: [{ pos: 'noun', en: `meaning ${idx + 1}`, nl: `uitleg ${idx + 1}` }],
    examples: [],
    collocations: null,
    derivatives: null,
    morphology: null,
    synonyms: null,
    audio_word_url: null,
    status: 'new',
    is_favorite: false,
    due_at: null,
    reps: 0,
    lapses: 0,
  }))
  request.mockImplementation(async url => {
    switch (url) {
      case '/api/home': return Response.json({ active_deck: deck, today_learned: 0, learn_remaining: 12 })
      case '/api/packs/manifest': return Response.json({ packs: [{ deck_id: 7, is_public: true, pack_url: '/packs/dutch-core.v1.json' }] })
      case '/api/sync/pull?since_seq=0&limit=500': return Response.json({ items: [], next_seq: 1, has_more: false })
      case '/api/sync/pull?since_seq=1&limit=500': return Response.json({ items: [], next_seq: 1, has_more: false })
      default: return Response.json({})
    }
  })
  audio.mockImplementation(async url => url === '/packs/dutch-core.v1.json'
    ? Response.json({ schema_version: 1, deck_id: 7, slug: 'dutch-core', content_version: 1, word_ids: packWords.map(w => w.id), sections: {}, words: packWords })
    : new Response())

  const summary = await getHomeCached()
  await syncHomePacks(summary)
  request.mockClear()

  render(<MemoryRouter><ArticleSprintPage userId={1} /></MemoryRouter>)
  expect(screen.getByText(/^meaning \d+$/)).toBeVisible()
  expect(request).not.toHaveBeenCalled()
})

it('ends the round automatically after the 30 second countdown', async () => {
  vi.useFakeTimers()
  request.mockImplementation(async url => {
    if (url === '/api/practice/articles?limit=30') return Response.json({ items })
    if (url === '/api/practice/attempts') return Response.json({ recorded: true, already_recorded: false, target_id: 1, skill: 'article', mistake_state: '' })
    return Response.json({ recorded: true, study_seconds: 30, already_recorded: false })
  })

  render(<MemoryRouter><ArticleSprintPage userId={1} /></MemoryRouter>)
  await act(async () => {
    await vi.runOnlyPendingTimersAsync()
  })
  expect(screen.getByRole('heading', { name: 'huis' })).toBeVisible()
  expect(screen.getByText('30s')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'het' }))
  expect(screen.getByRole('heading', { name: 'be·we·ging' })).toBeVisible()

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30000)
  })
  expect(screen.getByRole('heading', { name: '1 / 1' })).toBeVisible()
  expect(request.mock.calls.filter(([u]) => u === '/api/practice/sprint/finish')).toHaveLength(1)
})

it('preserves duration_ms on retry and shows an alert when starring a missed sprint word fails', async () => {
  vi.spyOn(Date, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(3500).mockReturnValue(9000)
  let finishAttempt = 0
  request.mockImplementation(async url => {
    if (url === '/api/practice/articles?limit=30') return Response.json({ items })
    if (url === '/api/practice/attempts') return Response.json({ recorded: true, already_recorded: false, target_id: 1, skill: 'article', mistake_state: 'open' })
    if (url === '/api/words/10/flags') return Response.json({}, { status: 500 })
    finishAttempt++
    if (finishAttempt === 1) return Response.json({}, { status: 503 })
    return Response.json({ recorded: true, study_seconds: 3, already_recorded: false })
  })

  render(<MemoryRouter><ArticleSprintPage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'huis' })
  fireEvent.click(screen.getByRole('button', { name: 'de' }))
  await screen.findByRole('button', { name: 'Continue' })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByRole('heading', { name: 'be·we·ging' })
  fireEvent.click(screen.getByRole('button', { name: 'de' }))

  await screen.findByRole('heading', { name: '1 / 2' })
  await screen.findByText(/Could not save sprint/)
  const finishCalls = () => request.mock.calls.filter(([u]) => u === '/api/practice/sprint/finish')
  const firstCall = finishCalls()[0]
  const firstKey = new Headers(firstCall[1]?.headers).get('Idempotency-Key')
  const firstDuration = JSON.parse(String(firstCall[1]?.body)).duration_ms

  fireEvent.click(screen.getByLabelText('Star huis'))
  await waitFor(() => expect(request.mock.calls.some(([u]) => u === '/api/words/10/flags')).toBe(true))
  expect(await screen.findByText('Could not update favorite. Try again.')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(screen.queryByText(/Could not save sprint/)).toBeNull())
  const retryCall = finishCalls()[1]
  expect(new Headers(retryCall[1]?.headers).get('Idempotency-Key')).toBe(firstKey)
  expect(JSON.parse(String(retryCall[1]?.body)).duration_ms).toBe(firstDuration)
})
