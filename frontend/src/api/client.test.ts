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

const routes: [string, string, () => Promise<unknown>, object?][] = [
  ['GET', '/health', client.getHealth],
  ['POST', '/auth/login', () => client.login('a', 'b'), { email: 'a', password: 'b' }],
  ['POST', '/auth/register', () => client.register('a', 'b', 'c'), { email: 'a', password: 'b', display_name: 'c' }],
  ['GET', '/home', client.getHome],
  ['GET', '/decks', client.getDecks],
  ['PATCH', '/decks/2/settings', () => client.updateDeckSettings(2, { is_active: true }), { is_active: true }],
  ['GET', '/learn/session', client.getLearnSession],
  ['POST', '/learn/graduate', () => client.graduateLearn(7, false), { word_id: 7, had_errors: false }],
  ['GET', '/review/session', client.getReviewSession],
  ['GET', '/review/session?deck_id=3', () => client.getReviewSession(3)],
  ['POST', '/review/submit', () => client.submitReview(7, 'again'), { word_id: 7, rating: 'again' }],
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

it('sends the caller’s key unchanged on retries of both study submissions', async () => {
  for (const submit of [
    (key: string) => client.graduateLearn(7, false, key),
    (key: string) => client.submitReview(7, 'again', key),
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
