import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { audioPlayer } from '../audio/player'
import { getHomeCached, setCacheUser, syncHomePacks } from '../session/cache'
import { setIDBFactoryForTest } from '../session/packStore'
import { setPreferencesUser, updatePreferences } from '../session/preferences'
import { SpellingPage } from './SpellingPage'

const items = [
  { word_id: 10, lemma: 'fiets', variants: [], syllables: null, article: 'de', pos: 'noun', en: 'bicycle', audio_word_url: '/audio/fiets.mp3' },
  { word_id: 11, lemma: 'café', variants: [], syllables: 'ca·fé', article: 'het', pos: 'noun', en: 'cafe', audio_word_url: '/audio/cafe.mp3' },
  { word_id: 12, lemma: 'uitspraak', variants: [], syllables: 'uit·spraak', article: 'de', pos: 'noun', en: 'pronunciation', audio_word_url: '/audio/uitspraak.mp3' },
  { word_id: 13, lemma: 'opbellen', variants: [], syllables: 'op·bel·len', article: null, pos: 'verb', en: 'to call', audio_word_url: '/audio/opbellen.mp3' },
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
  vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => {})
  vi.spyOn(audioPlayer, 'play').mockResolvedValue()
})

afterEach(() => {
  cleanup()
  setIDBFactoryForTest(undefined)
  setPreferencesUser(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('runs spelling dictation flow, keeps syllables hidden until answer, tolerates accents, reports attempts, and logs session idempotently', async () => {
  const attempts: { key: string | null; body: Record<string, unknown> }[] = []
  let finishCalls = 0
  request.mockImplementation(async (url, init) => {
    if (url === '/api/practice/spelling?limit=15') return Response.json({ items })
    if (url === '/api/practice/attempts') {
      attempts.push({ key: new Headers(init?.headers).get('Idempotency-Key'), body: JSON.parse(String(init?.body)) })
      return Response.json({ recorded: true, already_recorded: false, target_id: 1, skill: 'spelling', mistake_state: 'open' })
    }
    if (url === '/api/words/12/flags') return Response.json({ word_id: 12, status: 'learned', is_favorite: true })
    if (url === '/api/practice/sprint/finish') {
      finishCalls++
      if (finishCalls === 1) return Response.json({}, { status: 503 })
      return Response.json({ recorded: true, study_seconds: 25, already_recorded: false })
    }
    return Response.json({})
  })

  render(<MemoryRouter><SpellingPage userId={1} /></MemoryRouter>)
  await screen.findByText('bicycle')
  expect(screen.getByRole('link', { name: 'Back to Practice' })).toHaveAttribute('href', '/practice')
  expect(request.mock.calls[0][0]).toBe('/api/practice/spelling?limit=15')
  expect(screen.queryByText('fiets')).toBeNull()
  await waitFor(() => expect(audioPlayer.play).toHaveBeenCalledWith('/audio/fiets.mp3'))

  fireEvent.click(screen.getByRole('button', { name: 'Play audio' }))
  expect(audioPlayer.play).toHaveBeenCalledTimes(2)

  fireEvent.change(screen.getByLabelText('Spell the Dutch word'), { target: { value: 'fiets' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))
  expect(screen.getByText('Correct')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'fiets' })).toBeVisible()
  expect(screen.getByText('de')).toHaveClass('text-[var(--accent-noun)]')

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  await screen.findByText('cafe')
  expect(screen.queryByText('ca·fé')).toBeNull()
  expect(screen.queryByText('café')).toBeNull()

  fireEvent.change(screen.getByLabelText('Spell the Dutch word'), { target: { value: 'cafe' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))
  expect(screen.getByText('Correct')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'ca·fé' })).toBeVisible()
  expect(screen.getByText('Exact spelling')).toBeVisible()
  expect(screen.getByText('café')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  await screen.findByText('pronunciation')
  expect(screen.queryByText('uit·spraak')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Hint' }))
  expect(screen.getByText('u _ _ _ _ _ _ _ _')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Hint' }))
  expect(screen.getByText('u i _ _ _ _ _ _ _')).toBeVisible()

  fireEvent.change(screen.getByLabelText('Spell the Dutch word'), { target: { value: 'uitsprak' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))
  expect(screen.getByText('Missed')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'uit·spraak' })).toBeVisible()
  expect(screen.getByText('Your answer')).toBeVisible()
  expect(screen.getByText('Spelling')).toBeVisible()

  fireEvent.click(screen.getByLabelText('Star uitspraak'))
  await waitFor(() => expect(screen.getByLabelText('Unstar uitspraak')).toHaveAttribute('aria-pressed', 'true'))
  expect(request.mock.calls.some(([u]) => u === '/api/words/12/flags')).toBe(true)

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  await screen.findByText('to call')
  fireEvent.click(screen.getByRole('button', { name: 'Show answer' }))
  expect(screen.getByText('Missed')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'op·bel·len' })).toBeVisible()
  expect(screen.queryByText('Your answer')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Finish' }))
  await screen.findByRole('heading', { name: '2 / 4' })
  expect(screen.getByText('50% accuracy')).toBeVisible()
  expect(screen.getByText('Best streak 2')).toBeVisible()
  expect(screen.getByLabelText('Unstar uitspraak')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByLabelText('Star opbellen')).toHaveAttribute('aria-pressed', 'false')

  await screen.findByRole('alert')
  const finishList = () => request.mock.calls.filter(([u]) => u === '/api/practice/sprint/finish')
  const firstKey = new Headers(finishList()[0][1]?.headers).get('Idempotency-Key')
  expect(firstKey).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  const retryKey = new Headers(finishList()[1][1]?.headers).get('Idempotency-Key')
  expect(retryKey).toBe(firstKey)
  expect(JSON.parse(String(finishList()[1][1]?.body))).toMatchObject({ total: 4, correct: 2 })

  expect(attempts).toHaveLength(4)
  expect(attempts[2].key).toBeTruthy()
  expect(attempts[2].body).toMatchObject({
    target_kind: 'word', target_key: 'word:uitspraak', word_id: 12,
    skill: 'spelling', exercise_type: 'typing', correct: false, hint_used: true, error_code: 'wrong_spelling',
  })

  fireEvent.click(screen.getByRole('button', { name: 'Practice 2 again' }))
  expect(screen.getByText('1 / 2')).toBeVisible()
  expect(screen.getByText('pronunciation')).toBeVisible()
  expect(screen.getByRole('textbox')).toHaveValue('')
  expect(screen.queryByText('u i _ _ _ _ _ _ _')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show answer' }))
  fireEvent.keyDown(window, { key: 'Enter' })
  expect(screen.getByText('2 / 2')).toBeVisible()
  expect(screen.getByText('to call')).toBeVisible()
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus())
  expect(finishCalls).toBe(2)
})

it('respects syllableBreaks and autoPlay off preferences on reveal', async () => {
  updatePreferences({ autoPlay: 'off', syllableBreaks: false })
  reply({ items: [items[1]] })

  render(<MemoryRouter><SpellingPage userId={1} /></MemoryRouter>)
  await screen.findByText('cafe')
  expect(audioPlayer.play).not.toHaveBeenCalled()

  fireEvent.change(screen.getByLabelText('Spell the Dutch word'), { target: { value: 'café' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))
  expect(screen.getByRole('heading', { name: 'café' })).toBeVisible()
  expect(screen.queryByText('ca·fé')).toBeNull()
})

it('samples spelling locally from IndexedDB pack without requesting /api/practice/spelling', async () => {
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
  const packWords = Array.from({ length: 6 }, (_, idx) => ({
    id: idx + 1,
    lemma: `woord${idx + 1}`,
    syllables: null,
    variants: [],
    article: 'het',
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
    audio_word_url: `/audio/woord${idx + 1}.mp3`,
    status: 'new',
    is_favorite: false,
    due_at: null,
    reps: 0,
    lapses: 0,
  }))
  request.mockImplementation(async url => {
    switch (url) {
      case '/api/home': return Response.json({ active_deck: deck, today_learned: 0, learn_remaining: 6 })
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

  render(<MemoryRouter><SpellingPage userId={1} /></MemoryRouter>)
  expect(await screen.findByText('1 / 6')).toBeVisible()
  expect(screen.queryByText('Loading')).toBeNull()
  expect(request.mock.calls.map(([url]) => url)).not.toContain('/api/practice/spelling?limit=15')
})

it('preserves duration_ms on retry and surfaces star failure errors in SpellingPage', async () => {
  vi.spyOn(Date, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(4000).mockReturnValue(12000)
  let finishCalls = 0
  request.mockImplementation(async url => {
    if (url === '/api/practice/spelling?limit=15') return Response.json({ items: [items[0]] })
    if (url === '/api/practice/attempts') return Response.json({ recorded: true, already_recorded: false, target_id: 1, skill: 'spelling', mistake_state: 'open' })
    if (url === '/api/words/10/flags') return Response.json({}, { status: 500 })
    finishCalls++
    if (finishCalls === 1) return Response.json({}, { status: 503 })
    return Response.json({ recorded: true, study_seconds: 3, already_recorded: false })
  })

  render(<MemoryRouter><SpellingPage userId={1} /></MemoryRouter>)
  await screen.findByText('bicycle')
  fireEvent.click(screen.getByRole('button', { name: 'Show answer' }))
  fireEvent.click(screen.getByLabelText('Star fiets'))
  expect(await screen.findByText('Could not update favorite. Try again.')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Finish' }))
  await screen.findByText(/Could not save session/)
  const finishList = () => request.mock.calls.filter(([u]) => u === '/api/practice/sprint/finish')
  const firstFinish = finishList()[0]
  const firstKey = new Headers(firstFinish[1]?.headers).get('Idempotency-Key')
  const firstDuration = JSON.parse(String(firstFinish[1]?.body)).duration_ms

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(screen.queryByText(/Could not save session/)).toBeNull())
  const retryFinish = finishList()[1]
  expect(new Headers(retryFinish[1]?.headers).get('Idempotency-Key')).toBe(firstKey)
  expect(JSON.parse(String(retryFinish[1]?.body)).duration_ms).toBe(firstDuration)
})
