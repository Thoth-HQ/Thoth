import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  getHomeCached, getLearnSessionCached, getReviewSessionCached, invalidateStudyCache,
  peekLearnSession, peekReviewSession, prefetchLearnSession, prefetchReviewSession, setCacheUser, warmAudio,
} from './cache'

const request = vi.fn<typeof fetch>()

function deferredResponse() {
  let resolve!: (response: Response) => void
  request.mockReturnValueOnce(new Promise<Response>(done => { resolve = done }))
  return resolve
}

beforeEach(() => {
  setCacheUser(null)
  setCacheUser(1)
  request.mockReset().mockImplementation(async () => Response.json({ items: [] }))
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('localStorage', { getItem: () => null })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shares in-flight and completed reads per session and deck', async () => {
  prefetchLearnSession()
  prefetchReviewSession()
  prefetchReviewSession(2)
  const learn = getLearnSessionCached()
  const review = getReviewSessionCached(2)
  expect(getLearnSessionCached()).toBe(learn)
  expect(getReviewSessionCached(2)).toBe(review)
  await Promise.all([learn, review, getReviewSessionCached(), getReviewSessionCached(3)])
  setCacheUser(1)
  expect(await getLearnSessionCached()).toBe(peekLearnSession())
  expect(await getReviewSessionCached(2)).toBe(peekReviewSession(2))
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    '/api/learn/session', '/api/review/session', '/api/review/session?deck_id=2', '/api/review/session?deck_id=3',
  ])
})

it('clears home and study sessions on logout, including a subsequent login as the same user', async () => {
  await Promise.all([getHomeCached(), getLearnSessionCached(), getReviewSessionCached(4)])
  setCacheUser(null)
  expect(peekLearnSession()).toBeUndefined()
  expect(peekReviewSession(4)).toBeUndefined()
  setCacheUser(1)
  await Promise.all([getHomeCached(), getLearnSessionCached(), getReviewSessionCached(4)])
  expect(request).toHaveBeenCalledTimes(6)
})

it.each(['switch', 'mutation'] as const)('drops late session and audio writes after a %s', async reason => {
  const resolve = deferredResponse()
  prefetchLearnSession()
  const stale = getLearnSessionCached()
  if (reason === 'switch') setCacheUser(2)
  else invalidateStudyCache()
  const current = await getLearnSessionCached()
  resolve(Response.json({ items: [{ word: { audio_word_url: '/old.mp3', examples: [] } }] }))
  await stale
  expect(peekLearnSession()).toBe(current)
  expect(await getLearnSessionCached()).toBe(current)
  expect(request).toHaveBeenCalledTimes(2)
})

it('keeps a new in-flight read when an invalidated read fails', async () => {
  const resolve = deferredResponse()
  const stale = getHomeCached()
  invalidateStudyCache()
  const finish = deferredResponse()
  const fresh = getHomeCached()
  resolve(Response.json({}, { status: 503 }))
  await expect(stale).rejects.toMatchObject({ status: 503 })
  expect(getHomeCached()).toBe(fresh)
  finish(Response.json({ learn_remaining: 5 }))
  expect(await getHomeCached()).toEqual({ learn_remaining: 5 })
})

it.each(['2026-06-01T22:00:00Z', '2026-12-01T23:00:00Z'])('expires at Amsterdam midnight (%s)', async midnight => {
  const time = Date.parse(midnight)
  vi.setSystemTime(time - 1)
  const load = () => Promise.all([getHomeCached(), getLearnSessionCached(), getReviewSessionCached(5)])
  await load()
  await load()
  expect(request).toHaveBeenCalledTimes(3)
  vi.setSystemTime(time)
  expect(peekLearnSession()).toBeUndefined()
  expect(peekReviewSession(5)).toBeUndefined()
  await load()
  expect(request).toHaveBeenCalledTimes(6)
})

it('warms only the first three prefetched items including examples', async () => {
  const items = [1, 2, 3, 4].map(id => ({
    word: { audio_word_url: '/word' + id, examples: [{ audio_url: '/example' + id }] },
  }))
  request.mockResolvedValueOnce(Response.json({ items }))
  prefetchReviewSession(3)
  await vi.waitFor(() => expect(request.mock.calls.slice(1)).toEqual([
    ['/word1'], ['/example1'], ['/word2'], ['/example2'], ['/word3'], ['/example3'],
  ]))
})

it('uses plain fetch with two concurrent downloads across calls and continues after errors', async () => {
  const first = deferredResponse()
  const second = deferredResponse()
  warmAudio([null, '', '  ', undefined, '/a', '/a', '/b'])
  warmAudio(['/b', '/c', '/d'])
  expect(request.mock.calls).toEqual([['/a'], ['/b']])
  const stream = new TransformStream()
  first(new Response(stream.readable))
  await Promise.resolve()
  expect(request).toHaveBeenCalledTimes(2)
  request.mockRejectedValueOnce(new TypeError())
  second(new Response())
  await vi.waitFor(() => expect(request.mock.calls).toEqual([['/a'], ['/b'], ['/c'], ['/d']]))
  await stream.writable.close()
})

it('remembers at most 500 audio URLs and evicts the oldest first', async () => {
  const urls = Array.from({ length: 501 }, (_, i) => '/audio/' + i)
  warmAudio(urls)
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(501))
  warmAudio([urls[500], urls[0]])
  expect(request).toHaveBeenCalledTimes(502)
  expect(request).toHaveBeenLastCalledWith(urls[0])
})

it('skips audio entirely while data saver is enabled', () => {
  const connection = { saveData: true }
  vi.stubGlobal('navigator', { connection })
  warmAudio(['/a'])
  expect(request).not.toHaveBeenCalled()
  connection.saveData = false
  warmAudio(['/a'])
  expect(request).toHaveBeenCalledWith('/a')
})
