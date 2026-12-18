import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  getHomeCached, getLearnSessionCached, getReviewSessionCached, invalidateStudyCache,
  peekLearnSession, peekReviewSession, prefetchLearnSession, prefetchReviewSession, recordStudyMutation, setCacheUser, syncHomePacks, warmAudio,
} from './cache'
import { getCachedProgress, getCachedWord, isUserProgressSynced, setIDBFactoryForTest } from './packStore'
import { getCachedWordNote, getSavedSentenceId } from './extrasStore'
import { getPreferences, setPreferencesUser, updatePreferences } from './preferences'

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
  setPreferencesUser(1)
})

afterEach(() => {
  setPreferencesUser(null)
  setIDBFactoryForTest(undefined)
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

// Empty backing store for exercising the real sync and session paths in one login.
function emptyIDB() {
  const store = {
    get: () => ({ result: undefined }), getAll: () => ({ result: [] }),
    index: () => store, put: () => {},
  }
  const db = {
    close() {},
    transaction() {
      const tx = { objectStore: () => store, oncomplete: () => {} }
      queueMicrotask(() => tx.oncomplete())
      return tx
    },
  }
  return {
    open() {
      const req = { result: db, onsuccess: () => {} }
      queueMicrotask(() => req.onsuccess())
      return req
    },
  } as unknown as IDBFactory
}

const preferences = { auto_play: 'off', article_colors: false, syllable_breaks: true, review_batch_size: 10 }

async function warmPack(count = 5) {
  setCacheUser(null)
  setIDBFactoryForTest(emptyIDB())
  setCacheUser(1)
  const deck = { id: 8, is_public: false, content_version: 1, daily_new_limit: 2, hide_article_before_answer: true }
  const words = Array.from({ length: count }, (_, i) => ({
    id: i + 1, lemma: 'word' + i, pos: 'noun', senses: [{ en: 'meaning' + i }], examples: [],
  }))
  const pack = { deck_id: 8, content_version: 1, words, word_ids: words.map(w => w.id) }
  request.mockImplementation(async url => {
    switch (url) {
      case '/api/home': return Response.json({ active_deck: deck, today_learned: 0, learn_remaining: 2, preferences })
      case '/api/notes?after_id=0&limit=100': return Response.json({ items: [{ word_id: 1, note: 'note' }] })
      case '/api/sentences?after_id=0&limit=100': return Response.json({ items: [{ nl: 'Hoi!', id: 4 }] })
      case '/api/packs/manifest': return Response.json({ packs: [] })
      case '/api/decks/8/pack': return Response.json(pack)
      case '/api/sync/pull?since_seq=0&limit=500':
        return Response.json({ items: [{ word_id: 1, status: 'learned', sync_seq: 5 }], next_seq: 5, has_more: false })
      case '/api/sync/pull?since_seq=5&limit=500':
        return Response.json({ items: [], next_seq: 5, has_more: false })
      case '/api/review/queue?deck_id=8':
      case '/api/review/queue?deck_id=8&mode=weak&limit=10':
        return Response.json({ items: [{ word_id: 1, intervals: { good: { label: '2d' } } }] })
      case '/api/review/queue?mode=weak&limit=10':
      case '/api/review/queue': return Response.json({ items: [{ word_id: 99 }] })
      default: return Response.json({ items: [] })
    }
  })
  const summary = await getHomeCached()
  await syncHomePacks(summary)
  return summary
}

const requestedPaths = () => request.mock.calls.map(([url]) => url)

it('hydrates home preferences without IndexedDB and does not replay a cached snapshot over edits', async () => {
  setIDBFactoryForTest(null)
  request.mockResolvedValueOnce(Response.json({ preferences }))
  const summary = await getHomeCached()
  await syncHomePacks(summary)
  expect(getPreferences()).toMatchObject({ autoPlay: 'off', articleColors: false, reviewBatchSize: 10 })
  updatePreferences({ reviewBatchSize: 50 })
  await syncHomePacks(summary)
  expect(getPreferences().reviewBatchSize).toBe(50)
  expect(requestedPaths()).toEqual(['/api/home'])
})

it('ignores a previous account’s home response even when it arrives after login', async () => {
  const finish = deferredResponse()
  const old = getHomeCached()
  setCacheUser(2)
  setPreferencesUser(2)
  finish(Response.json({ preferences, active_deck: { id: 8 } }))
  await syncHomePacks(await old)
  expect(getPreferences().reviewBatchSize).toBe(0)
  expect(requestedPaths()).toEqual(['/api/home'])
})

it('loads extras after the pack, refreshes them on unchanged progress and clears them on user switch', async () => {
  const summary = await warmPack()
  expect(requestedPaths().slice(-2)).toEqual(['/api/notes?after_id=0&limit=100', '/api/sentences?after_id=0&limit=100'])
  expect(getCachedWordNote(1)).toBe('note')
  expect(getSavedSentenceId('Hoi!')).toBe(4)
  request.mockClear()
  await syncHomePacks(summary)
  expect(requestedPaths()).toEqual([
    '/api/sync/pull?since_seq=5&limit=500', '/api/notes?after_id=0&limit=100', '/api/sentences?after_id=0&limit=100',
  ])
  setCacheUser(2)
  expect(getCachedWordNote(1)).toBe('')
  expect(getSavedSentenceId('Hoi!')).toBeUndefined()
})

it('partitions review prefetch by mode, limit and deck while sharing equivalent defaults', async () => {
  const weak = { mode: 'weak', limit: 10 } as const
  prefetchReviewSession(weak)
  const session = await getReviewSessionCached({ ...weak })
  expect(peekReviewSession(weak)).toBe(session)
  expect(peekReviewSession({ limit: 10 })).toBeUndefined()
  expect(peekReviewSession({ mode: 'weak', limit: 20 })).toBeUndefined()
  expect(peekReviewSession({ ...weak, deckId: 8 })).toBeUndefined()
  expect(getReviewSessionCached(8)).toBe(getReviewSessionCached({ deckId: 8, mode: 'due', limit: 0 }))
  await getReviewSessionCached(8)
  await getReviewSessionCached({ mode: 'due', limit: 10 })
  expect(requestedPaths()).toEqual([
    '/api/review/session?mode=weak&limit=10', '/api/review/session?deck_id=8', '/api/review/session?limit=10',
  ])
})

it('preserves weak mode and limit through local hydration and missing-word fallback', async () => {
  await warmPack()
  request.mockClear()
  const weak = { mode: 'weak', limit: 10 } as const
  const session = await getReviewSessionCached({ ...weak, deckId: 8 })
  expect(session.items[0].word.id).toBe(1)
  await getReviewSessionCached(weak)
  expect(requestedPaths()).toEqual([
    '/api/review/queue?deck_id=8&mode=weak&limit=10', '/api/review/queue?mode=weak&limit=10',
    '/api/review/session?mode=weak&limit=10',
  ])
})

it('serves a stable synchronous Learn read from synced progress without fetching the session', async () => {
  await warmPack()
  const session = peekLearnSession()!
  expect(session.items.map(item => item.word.id)).toEqual([2, 3])
  expect(session.items[0].choices).toHaveLength(4)
  expect(await getLearnSessionCached()).toBe(session)
  invalidateStudyCache()
  await getHomeCached()
  const fresh = peekLearnSession()
  expect(fresh).toBeDefined()
  expect(peekLearnSession()).toBe(fresh)
  expect(await getLearnSessionCached()).toBe(fresh)
  expect(requestedPaths()).not.toContain('/api/learn/session')
})

it.each(['version', 'missing', 'small'])('uses the full Learn session when the pack is %s', async reason => {
  const home = await warmPack(reason === 'small' ? 3 : 5)
  if (reason !== 'small') {
    invalidateStudyCache()
    const changed = reason === 'version' ? { content_version: 2 } : { id: 9 }
    request.mockResolvedValueOnce(Response.json({ ...home, active_deck: { ...home.active_deck, ...changed } }))
    await getHomeCached()
    expect(peekLearnSession()).toBeUndefined()
  }
  expect((await getLearnSessionCached()).items).toEqual([])
  expect(requestedPaths().filter(path => path === '/api/learn/session')).toHaveLength(1)
})

it('shares a compact Review queue and falls back to the full session only for missing words', async () => {
  await warmPack()
  request.mockClear()
  const pending = getReviewSessionCached(8)
  expect(getReviewSessionCached(8)).toBe(pending)
  const session = await pending
  expect(session.items[0]).toMatchObject({ word: { id: 1, status: 'learned' }, intervals: { good: { label: '2d' } } })
  expect(peekReviewSession(8)).toBe(session)
  await getReviewSessionCached()
  expect(requestedPaths()).toEqual(['/api/review/queue?deck_id=8', '/api/review/queue', '/api/review/session'])
})

it('propagates compact queue errors and prevents late queues from requesting another user’s session', async () => {
  await warmPack()
  request.mockClear().mockResolvedValueOnce(new Response(null, { status: 404 }))
  await expect(getReviewSessionCached()).rejects.toMatchObject({ status: 404 })
  const finish = deferredResponse()
  const late = getReviewSessionCached()
  setCacheUser(2)
  finish(Response.json({ items: [{ word_id: 99 }] }))
  await expect(late).rejects.toMatchObject({ name: 'AbortError' })
  expect(peekReviewSession()).toBeUndefined()
  expect(requestedPaths()).toEqual(['/api/review/queue', '/api/review/queue'])
})

it('applies mutations synchronously, preserves the pull cursor and drops private data on account switch', async () => {
  await warmPack()
  await getReviewSessionCached(8)
  recordStudyMutation({ word_id: 2, status: 'mastered', sync_seq: 20 })
  expect(peekLearnSession()).toBeUndefined()
  expect(peekReviewSession(8)).toBeUndefined()
  expect(getCachedProgress(1, 2)?.status).toBe('mastered')
  await syncHomePacks(await getHomeCached())
  expect(requestedPaths()).toContain('/api/sync/pull?since_seq=5&limit=500')
  expect(peekLearnSession()?.items.map(item => item.word.id)).toEqual([3, 4])
  setCacheUser(2)
  expect(peekLearnSession()).toBeUndefined()
  expect(isUserProgressSynced(2)).toBe(false)
  expect(getCachedProgress(2, 2)).toBeUndefined()
  expect(getCachedWord(2, 2)).toBeUndefined()
  expect(getCachedWord(1, 2)).toBeUndefined()
})
