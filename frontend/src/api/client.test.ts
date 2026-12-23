import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as client from './client'

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  client.setToken('session')
})

afterEach(() => {
  vi.restoreAllMocks()
  client.clearToken()
  vi.unstubAllGlobals()
})

it('persists and removes the token', () => {
  expect(localStorage.getItem('thoth.token')).toBe('session')
  client.clearToken()
  expect(client.getToken()).toBeNull()
  expect(localStorage.getItem('thoth.token')).toBeNull()
})

it('survives storage read, write and removal failures without reviving an old token', () => {
  const denied = () => { throw new DOMException('', 'SecurityError') }
  const read = vi.spyOn(localStorage, 'getItem').mockImplementation(denied)
  expect(client.getToken()).toBe('session')
  read.mockRestore()
  vi.spyOn(localStorage, 'setItem').mockImplementation(denied)
  vi.spyOn(localStorage, 'removeItem').mockImplementation(denied)
  client.setToken('replacement')
  expect(client.getToken()).toBe('replacement')
  client.clearToken()
  expect(client.getToken()).toBeNull()
})

const sprint = { total: 10, correct: 7, duration_ms: 22100 }
const sentence = { nl: 'Ik lees.', word_id: 7, en: 'I read.', audio_url: '/audio/a.mp3', source_type: 'word_example' } as const
const routes: [string, string, () => Promise<unknown>, object?][] = [
  ['GET', '/dictionary/search?q=a+%26+b&limit=15', () => client.searchDictionary('a & b')],
  ['GET', '/export?scope=all', client.getUserExport],
  ['GET', '/export?scope=weak', () => client.getUserExport('weak')],
  ['GET', '/health', client.getHealth],
  ['GET', '/captures/capabilities', client.getCaptureCapabilities],
  ['GET', '/captures', client.listCaptures],
  ['GET', '/captures?category=menu&q=a+%26+b&page=2&limit=5',
    () => client.listCaptures({ category: 'menu', q: 'a & b', page: 2, limit: 5 })],
  ['GET', '/captures?category=street_sign', () => client.listCaptures({ category: 'street_sign' })],
  ['GET', '/captures?q=fiets', () => client.listCaptures({ q: 'fiets' })],
  ['GET', '/captures?page=3', () => client.listCaptures({ page: 3 })],
  ['GET', '/captures/4', () => client.getCapture(4)],
  ['PATCH', '/captures/4', () => client.updateCapture(4, { extracted_text: '', category: 'menu' }),
    { extracted_text: '', category: 'menu' }],
  ['DELETE', '/captures/4', () => client.deleteCapture(4)],
  ['POST', '/captures/4/enhance', () => client.enhanceCapture(4), {}],
  ['POST', '/captures/4/commit', () => client.commitCaptureWords(4, [7]), { word_ids: [7] }],
  ['POST', '/captures/4/commit', () => client.commitCaptureWords(4, [7], 2), { word_ids: [7], deck_id: 2 }],
  ['GET', '/words/7/captures', () => client.getWordCaptures(7)],
  ['POST', '/auth/login', () => client.login('a', 'b'), { email: 'a', password: 'b' }],
  ['POST', '/auth/register', () => client.register('a', 'b', 'c'), { email: 'a', password: 'b', display_name: 'c' }],
  ['POST', '/auth/demo', client.loginDemo],
  ['POST', '/demo/reset', client.resetDemo, {}],
  ['GET', '/home', client.getHome],
  ['GET', '/preferences', client.getPreferences],
  ['PATCH', '/preferences', () => client.updatePreferencesApi({
    auto_play: 'off', article_colors: false, syllable_breaks: undefined, review_batch_size: 0,
  }), { auto_play: 'off', article_colors: false, review_batch_size: 0 }],
  ['GET', '/words/7/note', () => client.getWordNote(7)],
  ['PUT', '/words/7/note', () => client.saveWordNote(7, ''), { note: '' }],
  ['GET', '/notes?page=1&limit=20', client.listWordNotes],
  ['GET', '/notes?page=3&limit=100', () => client.listWordNotes(3, 100)],
  ['GET', '/notes?after_id=42&limit=20', () => client.listWordNotes(1, 20, 42)],
  ['GET', '/corpus/search?q=wachten+op', () => client.searchCorpus('wachten op')],
  ['GET', '/corpus/search?q=wachten+op&register=spoken&limit=10&offset=20',
    () => client.searchCorpus('wachten op', { register: 'spoken', limit: 10, offset: 20 })],
  ['GET', '/corpus/search?q=a%2Bb+%26+c', () => client.searchCorpus('a+b & c', { register: 'all', limit: 0, offset: 0 })],
  ['GET', '/words/7/examples', () => client.getWordExamples(7)],
  ['GET', '/words/7/examples', () => client.getWordExamples(7, { register: 'all', limit: -1, offset: -1 })],
  ['GET', '/words/7/examples?register=formal&limit=5&offset=10',
    () => client.getWordExamples(7, { register: 'formal', limit: 5, offset: 10 })],
  ['GET', '/words/7/examples?limit=5', () => client.getWordExamples(7, { limit: 5, offset: 0 })],
  ['GET', '/sentences?page=1&limit=20', client.listSentences],
  ['GET', '/sentences?page=2&limit=10', () => client.listSentences(2, 10)],
  ['GET', '/sentences?after_id=0&limit=10', () => client.listSentences(1, 10, 0)],
  ['POST', '/sentences', () => client.saveSentence(sentence), sentence],
  ['POST', '/sentences', () => client.saveSentence({ ...sentence, target_forms: ['lees'] }), { ...sentence, target_forms: ['lees'] }],
  ['POST', '/sentences', () => client.saveSentence({
    nl: 'Dag!', word_id: null, audio_url: null, en: undefined, source_type: undefined, target_forms: [],
  }), { nl: 'Dag!' }],
  ['DELETE', '/sentences/9', () => client.deleteSentence(9)],
  ['GET', '/practice/articles?limit=20', client.getArticlePractice],
  ['GET', '/practice/articles?limit=30', () => client.getArticlePractice(30)],
  ['POST', '/practice/sprint/finish', () => client.finishArticleSprint(sprint), sprint],
  ['GET', '/practice/spelling?limit=15', client.getSpellingPractice],
  ['GET', '/practice/spelling?limit=25', () => client.getSpellingPractice(25)],
  ['GET', '/practice/verbs?limit=15', client.getVerbPractice],
  ['GET', '/practice/verbs?limit=20', () => client.getVerbPractice(20)],
  ['POST', '/practice/attempts', () => client.recordPracticeAttempt({
    target_kind: 'word', target_key: 'word:fiets', word_id: 7, skill: 'article',
    exercise_type: 'choice', prompt_hash: 'p1', correct: false, hint_used: false,
    error_code: 'wrong_article', duration_ms: 999_999, sample_prompt: { lemma: 'fiets' },
  }), {
    target_kind: 'word', target_key: 'word:fiets', word_id: 7, skill: 'article',
    exercise_type: 'choice', prompt_hash: 'p1', correct: false, hint_used: false,
    error_code: 'wrong_article', duration_ms: 600_000, sample_prompt: { lemma: 'fiets' },
  }],
  ['POST', '/practice/attempts', () => client.recordPracticeAttempt({
    target_kind: 'grammar', target_key: 'grammar:v2', word_id: null, skill: 'word_order',
    exercise_type: 'token_order', prompt_hash: 'p2', correct: true,
  }), {
    target_kind: 'grammar', target_key: 'grammar:v2', skill: 'word_order',
    exercise_type: 'token_order', prompt_hash: 'p2', correct: true,
  }],
  ['GET', '/practice/mistakes?limit=10', client.getActiveMistakes],
  ['GET', '/practice/mistakes?limit=5', () => client.getActiveMistakes(5)],
  ['POST', '/practice/mistakes/dismiss', () => client.dismissMistake(3, 'cloze'), { target_id: 3, skill: 'cloze' }],
  ['GET', '/practice/cloze', client.getClozePractice],
  ['GET', '/practice/cloze?source=sentences&limit=10&sentence_id=4&word_id=7', () =>
    client.getClozePractice({ source: 'sentences', limit: 10, sentence_id: 4, word_id: 7 })],
  ['GET', '/practice/cloze?source=captures&capture_id=9', () =>
    client.getClozePractice({ source: 'captures', capture_id: 9 })],
  ['POST', '/practice/sprint/finish', () => client.finishPracticeSession(sprint), sprint],
  ['GET', '/decks', client.getDecks],
  ['POST', '/decks', () => client.createDeck({ name: 'Test', level: 'a2' }), { name: 'Test', level: 'a2' }],
  ['DELETE', '/decks/7', () => client.deleteDeck(7)],
  ['DELETE', '/decks/7/shelf', () => client.removeDeckFromShelf(7)],
  ['POST', '/decks/7/words', () => client.addDeckWord(7, 9), { word_id: 9, section: '' }],
  ['POST', '/decks/7/words', () => client.addDeckWord(7, 9, 'A'), { word_id: 9, section: 'A' }],
  ['DELETE', '/decks/7/words/9', () => client.deleteDeckWord(7, 9)],
  ['GET', '/packs/manifest', client.getPacksManifest],
  ['GET', '/sync/pull?since_seq=0&limit=500', client.pullProgress],
  ['GET', '/sync/pull?since_seq=8&limit=12', () => client.pullProgress(8, 12)],
  ['GET', '/review/queue', client.getReviewQueue],
  ['GET', '/review/queue?deck_id=7', () => client.getReviewQueue(7)],
  ['GET', '/review/queue?mode=weak&limit=10', () => client.getReviewQueue({ mode: 'weak', limit: 10 })],
  ['GET', '/review/queue', () => client.getReviewQueue({ mode: 'due', limit: 0 })],
  ['PATCH', '/decks/2/settings', () => client.updateDeckSettings(2, { is_active: true }), { is_active: true }],
  ['GET', '/learn/session', client.getLearnSession],
  ['POST', '/learn/graduate', () => client.graduateLearn(7, false), { word_id: 7, had_errors: false }],
  ['POST', '/learn/graduate', () => client.graduateLearn(7, true, undefined, 0),
    { word_id: 7, had_errors: true, duration_ms: 0 }],
  ['GET', '/review/session', client.getReviewSession],
  ['GET', '/review/session?deck_id=3', () => client.getReviewSession(3)],
  ['GET', '/review/session?deck_id=3&mode=weak&limit=10',
    () => client.getReviewSession({ deckId: 3, mode: 'weak', limit: 10 })],
  ['GET', '/review/session', () => client.getReviewSession({ mode: 'due', limit: -1 })],
  ['POST', '/review/submit', () => client.submitReview(7, 'again'), { word_id: 7, rating: 'again' }],
  ['POST', '/review/submit', () => client.submitReview(7, 'hard', undefined, { durationMs: 0, allowEarly: false }),
    { word_id: 7, rating: 'hard', duration_ms: 0 }],
  ['POST', '/review/submit', () => client.submitReview(7, 'good', undefined, { durationMs: 83, allowEarly: true }),
    { word_id: 7, rating: 'good', duration_ms: 83, allow_early: true }],
  ['GET', '/words?filter=weak', () => client.listWords('weak')],
  ['GET', '/words?filter=favorites', () => client.listWords('favorites')],
  ['GET', '/words?filter=learned&deck_id=3&page=2&limit=5', () => client.listWords('learned', { deckId: 3, page: 2, limit: 5 })],
  ['PATCH', '/words/1/flags', () => client.updateWordFlags(1, { is_favorite: false }), { is_favorite: false }],
  ['PATCH', '/words/2/flags', () => client.updateWordFlags(2, { mastered: true }), { mastered: true }],
  ['GET', '/stats?days=30', client.getStats],
  ['GET', '/stats?days=7', () => client.getStats(7)],
  ['GET', '/lookup?word=z%27n+%26+%C3%A9%C3%A9n', () => client.lookupWord("z'n & één")],
  ['GET', '/tts/lookup?word=a%2Bb', () => client.lookupAudio('a+b')],
]

it.each(routes)('%s %s matches the wire contract', async (method, path, call, body) => {
  const payload = { data: 1 }
  fetchMock.mockResolvedValueOnce(Response.json(payload))
  expect(await call()).toEqual(payload)
  const [url, options] = fetchMock.mock.calls[0]
  expect(url).toBe('/api' + path)
  expect(options?.method).toBe(method)
  expect(options?.body).toBe(JSON.stringify(body))
  const headers = new Headers(options?.headers)
  const publicRoute = path === '/health' || path.startsWith('/auth/')
  expect(headers.get('Authorization')).toBe(publicRoute ? null : 'Bearer session')
  expect(headers.has('Idempotency-Key')).toBe(!!body)
  if (body) expect(headers.get('Content-Type')).toBe('application/json')
})

it('propagates corpus search and word example errors', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'invalid query' }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ error: 'word not found' }, { status: 404 }))
  await expect(client.searchCorpus('')).rejects.toMatchObject({ name: 'ApiError', status: 400, message: 'invalid query' })
  await expect(client.getWordExamples(99)).rejects.toMatchObject({ name: 'ApiError', status: 404, message: 'word not found' })
})

it('omits null preferences from untyped input without losing false values', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({}))
  await client.updatePreferencesApi(JSON.parse('{"auto_play":null,"syllable_breaks":false,"review_batch_size":null}'))
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ syllable_breaks: false })
})

it('sends the caller’s key unchanged on retries of study submissions', async () => {
  for (const submit of [
    (key: string) => client.graduateLearn(7, false, key),
    (key: string) => client.submitReview(7, 'again', key),
    (key: string) => client.finishArticleSprint(sprint, key),
    (key: string) => client.finishPracticeSession(sprint, key),
    (key: string) => client.commitCaptureWords(4, [7], 2, key),
  ]) {
    const key = client.newIdempotencyKey()
    fetchMock.mockRejectedValueOnce(new TypeError()).mockResolvedValueOnce(Response.json({}))
    await expect(submit(key)).rejects.toMatchObject({ isNetwork: true })
    await submit(key)
    for (const [, options] of fetchMock.mock.calls.slice(-2)) {
      expect(new Headers(options?.headers).get('Idempotency-Key')).toBe(key)
    }
  }
})

it.each(['replacement', 'session'])('ignores a stale 401 after setting the token to %s', async token => {
  const listener = vi.fn()
  const unsubscribe = client.onUnauthorized(listener)
  fetchMock.mockResolvedValueOnce(new Response('', { status: 401 }))
  const pending = client.getHome()
  client.setToken(token)
  await expect(pending).rejects.toMatchObject({ status: 401 })
  expect(client.getToken()).toBe(token)
  expect(listener).not.toHaveBeenCalled()
  unsubscribe()
})

it('keeps an existing session on login failure and clears it on other current 401s', async () => {
  const listener = vi.fn()
  const unsubscribe = client.onUnauthorized(listener)
  fetchMock.mockImplementation(async () => Response.json({ error: 'unauthorized' }, { status: 401 }))
  await expect(client.login('a', 'b')).rejects.toMatchObject({ status: 401, message: 'unauthorized' })
  expect(client.getToken()).toBe('session')
  expect(listener).not.toHaveBeenCalled()
  await expect(client.getHome()).rejects.toBeInstanceOf(client.ApiError)
  expect(client.getToken()).toBeNull()
  expect(listener).toHaveBeenCalledOnce()
  unsubscribe()
  client.setToken('next')
  await expect(client.register('a', 'b')).rejects.toMatchObject({ status: 401 })
  expect(client.getToken()).toBeNull()
  expect(listener).toHaveBeenCalledOnce()
})

it('clears unauthorized sessions even with a non-JSON response', async () => {
  fetchMock.mockResolvedValueOnce(new Response('', { status: 401 }))
  await expect(client.getDecks()).rejects.toMatchObject({ status: 401 })
  expect(client.getToken()).toBeNull()
})

it.each([403, 409, 500, 503])('preserves HTTP %i as an error', async status => {
  fetchMock.mockResolvedValueOnce(new Response('unavailable', { status }))
  await expect(client.getLearnSession()).rejects.toMatchObject({ name: 'ApiError', status, isNetwork: false })
  expect(client.getToken()).toBe('session')
})

it('distinguishes malformed responses from network failures', async () => {
  fetchMock.mockResolvedValueOnce(new Response('invalid')).mockRejectedValueOnce(new TypeError())
  await expect(client.getReviewSession()).rejects.toMatchObject({ name: 'ApiError', status: 200, isNetwork: false })
  await expect(client.listWords('mastered')).rejects.toMatchObject({ name: 'ApiError', status: 0, isNetwork: true })
})

it.each([
  ['/packs/core.v1.json', null],
  ['/api/decks/1/pack', 'Bearer session'],
])('fetches %s directly with the appropriate credentials', async (url, authorization) => {
  const pack = { deck_id: 1 }
  fetchMock.mockResolvedValueOnce(Response.json(pack, { headers: { ETag: '"v1"' } }))
  expect(await client.fetchDeckPack(url!)).toEqual({ status: 200, pack, etag: '"v1"' })
  const [path, init] = fetchMock.mock.calls[0]
  expect(path).toBe(url)
  const headers = new Headers(init?.headers)
  expect(headers.get('Authorization')).toBe(authorization)
  expect(headers.has('If-None-Match')).toBe(false)
})

it('revalidates packs without trying to parse a 304 body', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: '"new"' } }))
  const fetchPack = () => client.fetchDeckPack('/api/decks/2/pack', '"old"')
  expect(await fetchPack()).toEqual({ status: 304, etag: '"old"' })
  expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('If-None-Match')).toBe('"old"')
  expect(await fetchPack()).toEqual({ status: 304, etag: '"new"' })
})

it('logs out only for a current authenticated pack 401', async () => {
  const listener = vi.fn()
  const unsubscribe = client.onUnauthorized(listener)
  fetchMock.mockImplementation(async () => Response.json({ error: 'expired' }, { status: 401 }))
  await expect(client.fetchDeckPack('/packs/a.json')).rejects.toMatchObject({ status: 401, message: 'expired' })
  expect(client.getToken()).toBe('session')
  const stale = client.fetchDeckPack('/api/decks/2/pack')
  client.setToken('next')
  await expect(stale).rejects.toMatchObject({ status: 401 })
  expect(client.getToken()).toBe('next')
  expect(listener).not.toHaveBeenCalled()
  await expect(client.fetchDeckPack('/api/decks/2/pack')).rejects.toMatchObject({ status: 401 })
  expect(client.getToken()).toBeNull()
  expect(listener).toHaveBeenCalledOnce()
  unsubscribe()
})

it.each([
  'https://other/packs/a.json', '//other/api/decks/1/pack', '/api/home', '/packs/../a',
  '/api/decks/%2e%2e/home', '/packs/..%2fother', '/packs/https://other', '/api/decks/\\other',
])('rejects unsafe pack URL %s before sending a request', async url => {
  await expect(client.fetchDeckPack(url)).rejects.toMatchObject({ status: 0, message: 'Invalid pack URL' })
  expect(fetchMock).not.toHaveBeenCalled()
})

it('passes the search signal through and preserves cancellation errors', async () => {
  const controller = new AbortController()
  const error = new DOMException('Cancelled', 'AbortError')
  fetchMock.mockRejectedValueOnce(error)
  const pending = client.searchDictionary('huis', 3, controller.signal)
  controller.abort()
  await expect(pending).rejects.toBe(error)
  expect(fetchMock).toHaveBeenCalledWith('/api/dictionary/search?q=huis&limit=3',
    expect.objectContaining({ signal: controller.signal }))
})

it('returns the favorite flag on a word lookup', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ query: 'huis', lemma: 'huis', in_words: true, is_favorite: true }))
  expect((await client.lookupWord('huis')).is_favorite).toBe(true)
})

it('omits the signal field when no AbortSignal is supplied', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({}))
  await client.getHealth()
  const init = fetchMock.mock.calls[0][1]!
  expect('signal' in init).toBe(false)
  expect(Object.keys(init).sort()).toEqual(['body', 'headers', 'method'])
})

it('keeps network errors as ApiError when a signal is present but not aborted', async () => {
  const controller = new AbortController()
  fetchMock.mockRejectedValueOnce(new TypeError('offline'))
  await expect(client.searchDictionary('huis', 5, controller.signal)).rejects.toMatchObject({
    name: 'ApiError', status: 0, isNetwork: true,
  })
})

it('rethrows an AbortError when the signal is already aborted', async () => {
  const controller = new AbortController()
  controller.abort()
  const error = new DOMException('Aborted', 'AbortError')
  fetchMock.mockRejectedValueOnce(error)
  await expect(client.searchDictionary('huis', 5, controller.signal)).rejects.toBe(error)
  expect(fetchMock).toHaveBeenCalledWith('/api/dictionary/search?q=huis&limit=5',
    expect.objectContaining({ signal: controller.signal }))
})

it('uploads a private photo with browser-generated multipart headers', async () => {
  fetchMock.mockResolvedValue(Response.json({ id: 4 }))
  const image = new Blob(['photo'], { type: 'image/jpeg' })
  expect(await client.createCapture({ image, filename: 'kaart.jpg', extractedText: 'soep', category: 'menu', enhance: false }))
    .toEqual({ id: 4 })
  const [url, init] = fetchMock.mock.calls[0]
  expect(url).toBe('/api/captures')
  expect(init?.method).toBe('POST')
  const headers = new Headers(init?.headers)
  expect(headers.get('Authorization')).toBe('Bearer session')
  expect(headers.has('Content-Type')).toBe(false)
  const form = init?.body as FormData
  expect(form).toBeInstanceOf(FormData)
  expect(form.get('image')).toMatchObject({ name: 'kaart.jpg', size: 5, type: 'image/jpeg' })
  expect(form.get('extracted_text')).toBe('soep')
  expect(form.get('category')).toBe('menu')
  expect(form.get('enhance')).toBe('false')
})

it('uploads a minimal capture with only image and explicit enhance enabled', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ id: 5 }))
  const image = new Blob(['photo'], { type: 'image/png' })
  expect(await client.createCapture({ image, enhance: true })).toEqual({ id: 5 })
  const [, init] = fetchMock.mock.calls[0]
  expect(new Headers(init?.headers).has('Content-Type')).toBe(false)
  const form = init?.body as FormData
  expect([...form.keys()]).toEqual(['image', 'enhance'])
  expect(form.get('image')).toMatchObject({ name: 'capture.jpg', size: 5, type: 'image/png' })
  expect(form.get('enhance')).toBe('true')
})

const photoUrl = '/api/captures/4/image'

it('loads private photo bytes with a bearer header and cancellation signal', async () => {
  const { signal } = new AbortController()
  fetchMock.mockResolvedValueOnce(new Response('photo', { headers: { 'Content-Type': 'image/jpeg' } }))
  const blob = await client.fetchCaptureImageBlob(photoUrl, signal)
  expect(await blob.text()).toBe('photo')
  expect(blob.type).toBe('image/jpeg')
  const [url, init] = fetchMock.mock.calls[0]
  expect(url).toBe(photoUrl)
  expect(init?.signal).toBe(signal)
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer session')
})

it.each([401, 404])('handles photo error %i', async status => {
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'Unavailable' }, { status }))
  await expect(client.fetchCaptureImageBlob(photoUrl)).rejects.toMatchObject({ name: 'ApiError', status, message: 'Unavailable' })
  expect(client.getToken()).toBe(status === 401 ? null : 'session')
})

it('surfaces capture photo network errors and cancellation without logging out', async () => {
  const listener = vi.fn()
  const unsubscribe = client.onUnauthorized(listener)
  fetchMock.mockRejectedValueOnce(new TypeError('offline'))
  await expect(client.fetchCaptureImageBlob(photoUrl)).rejects.toMatchObject({ status: 0, isNetwork: true })
  const controller = new AbortController()
  controller.abort()
  const aborted = new DOMException('Aborted', 'AbortError')
  fetchMock.mockRejectedValueOnce(aborted)
  await expect(client.fetchCaptureImageBlob(photoUrl, controller.signal)).rejects.toBe(aborted)
  expect(client.getToken()).toBe('session')
  expect(listener).not.toHaveBeenCalled()
  unsubscribe()
})

it('ignores a stale 401 from a capture photo request', async () => {
  const listener = vi.fn()
  const unsubscribe = client.onUnauthorized(listener)
  fetchMock.mockResolvedValueOnce(new Response('', { status: 401 }))
  const pending = client.fetchCaptureImageBlob(photoUrl)
  client.setToken('next')
  await expect(pending).rejects.toMatchObject({ status: 401 })
  expect(client.getToken()).toBe('next')
  expect(listener).not.toHaveBeenCalled()
  unsubscribe()
})

it.each(['https://example.org' + photoUrl, '/api/captures/../health', photoUrl + '?token=x'])(
  'rejects invalid photo path %s before sending credentials', async url => {
    await expect(client.fetchCaptureImageBlob(url)).rejects.toBeInstanceOf(client.ApiError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
