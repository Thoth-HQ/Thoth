import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { audioPlayer } from '../audio/player'
import { getHomeCached, setCacheUser, syncHomePacks } from '../session/cache'
import { setIDBFactoryForTest } from '../session/packStore'
import { setPreferencesUser, updatePreferences } from '../session/preferences'
import { VerbPracticePage } from './VerbPracticePage'

const items = [
  {
    word_id: 20, lemma: 'opbellen', syllables: 'op·bel·len', is_reflexive: false,
    en: 'to phone', audio_word_url: '/audio/opbellen.mp3',
    conjugations: {
      is_separable: true, auxiliary: 'hebben' as const,
      present_sg: 'bel op', past_sg: 'belde op', past_pl: 'belden op', past_participle: 'opgebeld',
    },
  },
  {
    word_id: 21, lemma: 'eten', syllables: 'e·ten', is_reflexive: false,
    en: 'to eat', audio_word_url: '/audio/eten.mp3',
    conjugations: {
      is_separable: false, auxiliary: 'hebben' as const,
      present_sg: 'eet', past_sg: 'at', past_pl: 'aten', past_participle: 'gegeten',
    },
  },
  {
    word_id: 22, lemma: 'gaan', syllables: null, is_reflexive: false,
    en: 'to go', audio_word_url: '/audio/gaan.mp3',
    conjugations: {
      is_separable: false, auxiliary: 'zijn' as const,
      present_sg: 'ga', past_sg: 'ging', past_pl: 'gingen', past_participle: 'gegaan',
    },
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
  vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => {})
  vi.spyOn(audioPlayer, 'play').mockResolvedValue()
  vi.spyOn(Math, 'random').mockReturnValue(0)
})

afterEach(() => {
  cleanup()
  setIDBFactoryForTest(undefined)
  setPreferencesUser(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('drills Dutch verb tenses, hides syllable breaks until answer, reports attempts, renders paradigm diff, and submits idempotently', async () => {
  const attempts: { key: string | null; body: Record<string, unknown> }[] = []
  let finishCalls = 0
  request.mockImplementation(async (url, init) => {
    if (url === '/api/practice/verbs?limit=15') return Response.json({ items })
    if (url === '/api/practice/attempts') {
      attempts.push({ key: new Headers(init?.headers).get('Idempotency-Key'), body: JSON.parse(String(init?.body)) })
      return Response.json({ recorded: true, already_recorded: false, target_id: 1, skill: 'conjugation', mistake_state: 'open' })
    }
    if (url === '/api/words/21/flags') return Response.json({ word_id: 21, status: 'learned', is_favorite: true })
    if (url === '/api/practice/sprint/finish') {
      finishCalls++
      if (finishCalls === 1) return Response.json({}, { status: 503 })
      return Response.json({ recorded: true, study_seconds: 18, already_recorded: false })
    }
    return Response.json({})
  })

  render(<MemoryRouter><VerbPracticePage userId={1} /></MemoryRouter>)

  // Item 0 with Math.random() = 0 in Fisher-Yates draws past_participle first from the 6-slot schedule.
  await screen.findByRole('heading', { name: 'opbellen' })
  expect(screen.getByRole('link', { name: 'Back to Practice' })).toHaveAttribute('href', '/practice')
  expect(request.mock.calls[0][0]).toBe('/api/practice/verbs?limit=15')
  expect(screen.queryByText('op·bel·len')).toBeNull()
  expect(screen.getByText('Participle')).toBeVisible()
  expect(screen.getByText('ik heb')).toBeVisible()

  fireEvent.change(screen.getByLabelText('Conjugate opbellen'), { target: { value: 'ik heb opgebeld' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))
  expect(screen.getByText('Correct')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'op·bel·len' })).toBeVisible()
  expect(screen.getByText('Separable verb')).toBeVisible()
  expect(screen.getByText('opgebeld')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  await screen.findByRole('heading', { name: 'eten' })
  expect(screen.queryByText('e·ten')).toBeNull()
  expect(screen.getByText('Past pl.')).toBeVisible()
  expect(screen.getByText('wij')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Hint' }))
  expect(screen.getByText('a _ _ _')).toBeVisible()

  fireEvent.change(screen.getByLabelText('Conjugate eten'), { target: { value: 'eetten' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))
  expect(screen.getByText('Missed')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'e·ten' })).toBeVisible()
  expect(screen.getByText('Your answer')).toBeVisible()
  expect(screen.getByText('Form')).toBeVisible()
  expect(screen.getByText('gegeten')).toBeVisible()

  fireEvent.click(screen.getByLabelText('Star eten'))
  await waitFor(() => expect(screen.getByLabelText('Unstar eten')).toHaveAttribute('aria-pressed', 'true'))
  expect(request.mock.calls.some(([u]) => u === '/api/words/21/flags')).toBe(true)

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  await screen.findByRole('heading', { name: 'gaan' })
  expect(screen.getByText('Present')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Show answer' }))
  expect(screen.getByText('Missed')).toBeVisible()
  expect(screen.queryByText('Your answer')).toBeNull()
  expect(screen.getByText('gegaan')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Finish' }))
  await screen.findByRole('heading', { name: '1 / 3' })
  expect(screen.getByText('33% accuracy')).toBeVisible()
  expect(screen.getByText('Best streak 1')).toBeVisible()
  expect(screen.getByLabelText('Unstar eten')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByLabelText('Star gaan')).toHaveAttribute('aria-pressed', 'false')

  await screen.findByRole('alert')
  const finishList = () => request.mock.calls.filter(([u]) => u === '/api/practice/sprint/finish')
  const firstKey = new Headers(finishList()[0][1]?.headers).get('Idempotency-Key')
  expect(firstKey).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  const retryKey = new Headers(finishList()[1][1]?.headers).get('Idempotency-Key')
  expect(retryKey).toBe(firstKey)
  expect(JSON.parse(String(finishList()[1][1]?.body))).toMatchObject({ total: 3, correct: 1 })

  expect(attempts).toHaveLength(3)
  expect(attempts[0].body).toMatchObject({
    target_kind: 'form', target_key: 'form:opbellen:past_participle', word_id: 20,
    skill: 'conjugation', exercise_type: 'typing', correct: true,
  })
  expect(attempts[1].body).toMatchObject({
    target_kind: 'form', target_key: 'form:eten:past_pl', word_id: 21,
    skill: 'conjugation', exercise_type: 'typing', correct: false, hint_used: true, error_code: 'wrong_conjugation',
  })

  fireEvent.click(screen.getByRole('button', { name: 'Practice 2 again' }))
  expect(screen.getByText('1 / 2')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'eten' })).toBeVisible()
  expect(screen.getByText('Past pl.')).toBeVisible()
  expect(screen.getByText('wij')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Show answer' }))
  fireEvent.keyDown(window, { key: ' ' })
  expect(screen.getByText('2 / 2')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'gaan' })).toBeVisible()
  expect(screen.getByText('Present')).toBeVisible()
  expect(finishCalls).toBe(2)
})

it('respects syllableBreaks and autoPlay off preferences on verb reveal', async () => {
  updatePreferences({ autoPlay: 'off', syllableBreaks: false })
  reply({ items: [items[0]] })

  render(<MemoryRouter><VerbPracticePage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'opbellen' })
  expect(audioPlayer.play).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Show answer' }))
  expect(screen.getByRole('heading', { name: 'opbellen' })).toBeVisible()
  expect(screen.queryByText('op·bel·len')).toBeNull()
})

it('samples verbs locally from IndexedDB pack without requesting /api/practice/verbs', async () => {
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
    lemma: `werkwoord${idx + 1}`,
    syllables: null,
    variants: [],
    article: null,
    plural: null,
    ipa: null,
    pos: 'verb',
    poses: ['verb'],
    is_reflexive: false,
    conjugations: {
      is_separable: false, auxiliary: 'hebben' as const,
      present_sg: `werk${idx + 1}`, past_sg: `werkte${idx + 1}`,
      past_pl: `werkten${idx + 1}`, past_participle: `gewerkt${idx + 1}`,
    },
    senses: [{ pos: 'verb', en: `work ${idx + 1}`, nl: `werken ${idx + 1}` }],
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

  render(<MemoryRouter><VerbPracticePage userId={1} /></MemoryRouter>)
  expect(await screen.findByText('1 / 6')).toBeVisible()
  expect(screen.queryByText('Loading')).toBeNull()
  expect(request.mock.calls.map(([url]) => url)).not.toContain('/api/practice/verbs?limit=15')
})

it('preserves duration_ms on retry and shows an alert when starring fails in VerbPracticePage', async () => {
  vi.spyOn(Date, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(5000).mockReturnValue(15000)
  let finishCalls = 0
  request.mockImplementation(async url => {
    if (url === '/api/practice/verbs?limit=15') return Response.json({ items: [items[0]] })
    if (url === '/api/practice/attempts') return Response.json({ recorded: true, already_recorded: false, target_id: 1, skill: 'conjugation', mistake_state: 'open' })
    if (url === '/api/words/20/flags') return Response.json({}, { status: 500 })
    finishCalls++
    if (finishCalls === 1) return Response.json({}, { status: 503 })
    return Response.json({ recorded: true, study_seconds: 4, already_recorded: false })
  })

  render(<MemoryRouter><VerbPracticePage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'opbellen' })
  fireEvent.click(screen.getByRole('button', { name: 'Show answer' }))
  fireEvent.click(screen.getByLabelText('Star opbellen'))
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

it('shows Wrong auxiliary diagnostic when submitting the wrong auxiliary verb', async () => {
  request.mockImplementation(async url => {
    if (url === '/api/practice/verbs?limit=15') return Response.json({ items: [items[0]] })
    return Response.json({ recorded: true, already_recorded: false, target_id: 1, skill: 'conjugation', mistake_state: 'open' })
  })

  render(<MemoryRouter><VerbPracticePage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'opbellen' })
  fireEvent.change(screen.getByLabelText('Conjugate opbellen'), { target: { value: 'ik ben opgebeld' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))
  expect(screen.getByText('Missed')).toBeVisible()
  expect(screen.getByText('Wrong auxiliary')).toBeVisible()
  expect(request.mock.calls.some(([u, init]) =>
    u === '/api/practice/attempts' && JSON.parse(String(init?.body)).error_code === 'wrong_auxiliary')).toBe(true)
})
