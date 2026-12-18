import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ActiveDeck, ProgressItem } from '../types/api'
import {
  applyLocalProgressMutation, clearUserPackData, evictPrivateDeckPack, getAllCachedWords, getCachedDeckPack,
  getCachedDistractorPool, getCachedProgress, getCachedWord, hasAnyCachedPack, hydratePackStore,
  isPackStoreSupported, isUserProgressSynced, setIDBFactoryForTest, setPackStoreUser, syncActiveDeckAndProgress,
} from './packStore'

// Asynchronous open, request callbacks and transaction completion with structured-cloned rows.
function memoryIDB() {
  type Row = Record<string, string | number>
  function store(keyPath: string) {
    const rows = new Map<string | number, Row>()
    const indexes = new Map<string, string>()
    return {
      createIndex(name: string, field: string) { indexes.set(name, field) },
      put(row: Row) { rows.set(row[keyPath], structuredClone(row)) },
      delete(key: string | number) { rows.delete(key) },
      get(key: string | number) { return { result: structuredClone(rows.get(key)) } },
      getAll() { return { result: structuredClone([...rows.values()]) } },
      index(name: string) {
        const field = indexes.get(name)!
        const matching = (value: number) => [...rows.values()].filter(row => row[field] === value)
        return {
          getAll(value: number) { return { result: structuredClone(matching(value)) } },
          getAllKeys(value: number) {
            const req = { result: matching(value).map(row => row[keyPath]), onsuccess: () => {} }
            queueMicrotask(() => req.onsuccess())
            return req
          },
        }
      },
    }
  }
  const stores = new Map<string, ReturnType<typeof store>>()
  const db = {
    createObjectStore(name: string, { keyPath }: IDBObjectStoreParameters) {
      const objectStore = store(String(keyPath))
      stores.set(name, objectStore)
      return objectStore
    },
    transaction: vi.fn(() => {
      const tx = {
        objectStore: (name: string) => stores.get(name)!,
        oncomplete: () => {},
      }
      queueMicrotask(() => queueMicrotask(() => tx.oncomplete()))
      return tx
    }),
    close: vi.fn(),
  }
  const open = vi.fn(() => {
    const req = { result: db, onupgradeneeded: () => {}, onsuccess: () => {} }
    queueMicrotask(() => {
      if (!stores.size) req.onupgradeneeded()
      req.onsuccess()
    })
    return req
  })
  return { factory: { open } as unknown as IDBFactory, db, open }
}

const deck: ActiveDeck = {
  id: 1, slug: 'core', name: 'Core', is_public: true, content_version: 1,
  daily_new_limit: 20, daily_review_limit: 50, hide_article_before_answer: false,
}
const personal = { ...deck, id: 2, is_public: false }
const progress = (word_id: number, sync_seq: number): ProgressItem => ({
  word_id, status: 'learned', is_favorite: true, due_at: '2026-03-01', reps: 2, lapses: 1,
  consecutive_lapses: 1, sync_seq, updated_at: '2026-02-01',
})
const makePack = (id: number, ids: number[], version = 1) => ({
  deck_id: id, slug: 'deck-' + id, content_version: version, schema_version: 1, sections: {},
  word_ids: ids, words: ids.map(id => ({ id, lemma: 'word' + id })),
})
const page = (next_seq = 0, items: ProgressItem[] = [], has_more = false) =>
  Response.json({ items, next_seq, has_more, server_time: '2026-01-01' })

const fetchMock = vi.fn<typeof fetch>()
let storage: ReturnType<typeof memoryIDB>
let pull: (since: number) => Response | Promise<Response>
let pack: (id: number) => Response | Promise<Response>
const calls = () => fetchMock.mock.calls.map(([url]) => url)
const pulls = () => calls().filter(url => String(url).startsWith('/api/sync/pull'))

beforeEach(() => {
  storage = memoryIDB()
  setIDBFactoryForTest(storage.factory)
  vi.stubGlobal('localStorage', { getItem: () => null })
  vi.stubGlobal('fetch', fetchMock)
  pull = since => page(since)
  pack = id => Response.json(makePack(id, [id * 10]), { headers: { ETag: '"v1"' } })
  fetchMock.mockReset().mockImplementation(async url => {
    const path = String(url)
    if (path === '/api/packs/manifest') return Response.json({ packs: [
      { deck_id: 1, is_public: true, pack_url: '/packs/core.v1.json' },
      { deck_id: 2, is_public: false, pack_url: '/api/decks/2/pack' },
    ] })
    if (path.startsWith('/api/sync/pull')) return pull(Number(new URL(path, 'https://test').searchParams.get('since_seq')))
    if (path === '/packs/core.v1.json') return pack(1)
    return pack(Number(path.split('/')[3]))
  })
  setPackStoreUser(1)
})

afterEach(() => {
  vi.unstubAllGlobals()
  setIDBFactoryForTest(undefined)
})

it('eagerly hydrates once, shares concurrent syncs and skips unchanged packs', async () => {
  const ready = hydratePackStore(1)
  expect(hydratePackStore(1)).toBe(ready)
  expect(await ready).toBe(true)
  expect(storage.open).toHaveBeenCalledWith('thoth-local-v1', 1)
  expect(storage.db.transaction).toHaveBeenCalledOnce()
  const sync = syncActiveDeckAndProgress(1, deck)
  expect(syncActiveDeckAndProgress(1, deck)).toBe(sync)
  expect(await sync).toEqual({ packUpdated: true, progressChanged: true })
  expect(getCachedWord(1, 10)?.lemma).toBe('word10')
  expect(isUserProgressSynced(1)).toBe(true)
  expect(await syncActiveDeckAndProgress(1, deck)).toEqual({ packUpdated: false, progressChanged: false })
  expect(calls().filter(url => url === '/packs/core.v1.json')).toHaveLength(1)
  expect(pulls()).toHaveLength(2)
})

it('retries missing static packs through the API and revalidates using the cached ETag', async () => {
  const fallback = pack
  pack = vi.fn(fallback).mockReturnValueOnce(new Response(null, { status: 404 }))
  await syncActiveDeckAndProgress(1, deck)
  expect(calls()).toContain('/api/decks/1/pack')
  pack = () => new Response(null, { status: 304 })
  const changedDeck = { ...deck, content_version: 2 }
  expect((await syncActiveDeckAndProgress(1, changedDeck)).packUpdated).toBe(false)
  const [, init] = fetchMock.mock.calls.at(-1)!
  expect(new Headers(init?.headers).get('If-None-Match')).toBe('"v1"')
  expect(getCachedDeckPack(1, 1)?.content_version).toBe(1)
  pack = () => Response.json(makePack(1, [11], 2))
  expect((await syncActiveDeckAndProgress(1, changedDeck)).packUpdated).toBe(true)
  expect(getCachedWord(1, 10)).toBeUndefined()
  expect(getCachedWord(1, 11)).toBeDefined()
})

it('rejects wrong deck IDs and malformed packs without losing progress', async () => {
  pack = () => Response.json(makePack(99, [1]))
  expect(await syncActiveDeckAndProgress(1, deck)).toEqual({ packUpdated: false, progressChanged: true })
  pack = () => Response.json({ deck_id: 1, words: null })
  await syncActiveDeckAndProgress(1, deck)
  expect(hasAnyCachedPack(1)).toBe(false)
})

it('persists paged progress and merges newer mutations without skipping intervening changes', async () => {
  pull = since => since === 0 ? page(5, [progress(1, 5)], true) : page(9, [progress(2, 9)])
  await syncActiveDeckAndProgress(1, deck)
  expect(pulls()).toEqual(['/api/sync/pull?since_seq=0&limit=500', '/api/sync/pull?since_seq=5&limit=500'])
  await applyLocalProgressMutation(1, { word_id: 1, status: 'mastered', sync_seq: 20, due_at: null })
  await applyLocalProgressMutation(1, { word_id: 1, status: 'new', sync_seq: 19 })
  await applyLocalProgressMutation(1, { word_id: 1, is_favorite: false })
  await applyLocalProgressMutation(1, { word_id: 3, is_favorite: true })
  setPackStoreUser(null)
  setPackStoreUser(1)
  await hydratePackStore(1)
  expect(getCachedProgress(1, 1)).toMatchObject({
    sync_seq: 20, status: 'mastered', due_at: null, is_favorite: false, consecutive_lapses: 1, reps: 2,
  })
  expect(getCachedProgress(1, 2)).toEqual(progress(2, 9))
  expect(getCachedProgress(1, 3)).toMatchObject({ status: 'new', reps: 0, is_favorite: true, sync_seq: 0 })
  pull = () => page(15, [progress(4, 12), progress(1, 15)])
  await syncActiveDeckAndProgress(1, deck)
  expect(pulls().at(-1)).toBe('/api/sync/pull?since_seq=9&limit=500')
  expect(getCachedProgress(1, 4)).toEqual(progress(4, 12))
  expect(getCachedProgress(1, 1)?.status).toBe('mastered')
})

it('does not publish an incomplete first sync or advance its cursor when pagination stalls', async () => {
  pull = since => since ? page(since, [], true) : page(7, [progress(1, 7)], true)
  expect((await syncActiveDeckAndProgress(1, deck)).progressChanged).toBe(false)
  expect(isUserProgressSynced(1)).toBe(false)
  expect(getCachedProgress(1, 1)).toBeUndefined()
  pull = () => page()
  await syncActiveDeckAndProgress(1, deck)
  expect(pulls().at(-1)).toBe('/api/sync/pull?since_seq=0&limit=500')
})

it('partitions private packs, words, progress and cursors and clears only the specified user', async () => {
  await syncActiveDeckAndProgress(1, deck)
  pull = () => page(8, [progress(20, 8)])
  await syncActiveDeckAndProgress(1, personal)
  expect(getCachedWord(1, 20)).toBeDefined()
  setPackStoreUser(2)
  expect(getCachedDeckPack(1, 2)).toBeUndefined()
  expect(getCachedWord(2, 20)).toBeUndefined()
  expect(getCachedWord(2, 10)).toBeDefined()
  expect(getCachedProgress(2, 20)).toBeUndefined()
  expect(getCachedDistractorPool(1, 2)).toEqual([])
  expect(isUserProgressSynced(2)).toBe(false)
  await hydratePackStore(2)
  expect(getCachedDeckPack(2, 2)).toBeUndefined()
  await applyLocalProgressMutation(1, { word_id: 20, sync_seq: 10 })
  pull = () => page(2, [progress(30, 2)])
  await syncActiveDeckAndProgress(2, { ...personal, id: 3 })
  expect(pulls().at(-1)).toBe('/api/sync/pull?since_seq=0&limit=500')
  setPackStoreUser(1)
  await hydratePackStore(1)
  expect(getCachedProgress(1, 20)).toEqual(progress(20, 8))
  expect(getCachedWord(1, 20)).toBeDefined()
  expect(getCachedWord(1, 30)).toBeUndefined()
  await clearUserPackData(1)
  expect(isUserProgressSynced(1)).toBe(false)
  expect(getCachedWord(1, 20)).toBeUndefined()
  await hydratePackStore(1)
  expect(getCachedWord(1, 10)).toBeDefined()
  expect(getCachedDeckPack(1, 2)).toBeUndefined()
  expect(getCachedProgress(1, 20)).toBeUndefined()
  expect(isUserProgressSynced(1)).toBe(false)
  setPackStoreUser(2)
  await hydratePackStore(2)
  expect(getCachedWord(2, 30)).toBeDefined()
  expect(getCachedProgress(2, 30)).toEqual(progress(30, 2))
  await evictPrivateDeckPack(2, 3)
  expect(getCachedWord(2, 30)).toBeUndefined()
  setPackStoreUser(null)
  setPackStoreUser(2)
  await hydratePackStore(2)
  expect(getCachedDeckPack(2, 3)).toBeUndefined()
  expect(getCachedProgress(2, 30)).toEqual(progress(30, 2))
})

it('drops in-flight private data even after switching back to the original owner', async () => {
  let finishPack!: (value: Response) => void
  let finishPull!: (value: Response) => void
  pack = () => new Promise(resolve => { finishPack = resolve })
  pull = () => new Promise(resolve => { finishPull = resolve })
  const pending = syncActiveDeckAndProgress(1, personal)
  await vi.waitFor(() => expect(finishPack).toBeDefined())
  setPackStoreUser(2)
  setPackStoreUser(1)
  finishPack(Response.json(makePack(2, [20])))
  finishPull(page(9, [progress(20, 9)]))
  expect(await pending).toEqual({ packUpdated: false, progressChanged: false })
  await hydratePackStore(1)
  expect(getCachedWord(1, 20)).toBeUndefined()
  expect(getCachedProgress(1, 20)).toBeUndefined()
  expect(isUserProgressSynced(1)).toBe(false)
})

it('returns every cached word once, with the active deck first and only for the current user', async () => {
  const ids = Array.from({ length: 300 }, (_, i) => i + 1)
  pack = id => Response.json(makePack(id, id === 1 ? ids : [1, ...ids.map(n => n + 300)]))
  await syncActiveDeckAndProgress(1, deck)
  await syncActiveDeckAndProgress(1, personal)
  const all = getAllCachedWords(1, 2)
  expect(all.filter(item => item.sameDeck)).toHaveLength(301)
  expect(all.map(item => item.word.id)).toEqual([1, ...ids.map(n => n + 300), ...ids.slice(1)])
  expect(all[300].sameDeck).toBe(true)
  expect(all[301].sameDeck).toBe(false)
  expect(getAllCachedWords(1).every(item => !item.sameDeck)).toBe(true)
  expect(getAllCachedWords(2, 2)).toEqual([])
})

it('applies consecutive lapses, preserves omitted counts and accepts an explicit reset', async () => {
  await applyLocalProgressMutation(1, { word_id: 1, consecutive_lapses: 3 })
  await applyLocalProgressMutation(1, { word_id: 1, is_favorite: true })
  expect(getCachedProgress(1, 1)?.consecutive_lapses).toBe(3)
  await applyLocalProgressMutation(1, { word_id: 1, consecutive_lapses: 0 })
  expect(getCachedProgress(1, 1)?.consecutive_lapses).toBe(0)
})

it('uses unique distractors with separate limits and excludes the active deck overflow', async () => {
  const ids = Array.from({ length: 270 }, (_, i) => i + 1)
  pack = id => Response.json(makePack(id, id === 1 ? ids : [1, ...ids.map(n => n + 270)]))
  await syncActiveDeckAndProgress(1, deck)
  await syncActiveDeckAndProgress(1, personal)
  const pool = getCachedDistractorPool(1, 1)
  expect(pool).toHaveLength(400)
  expect(pool.filter(c => c.sameDeck)).toHaveLength(250)
  expect(pool[250]).toMatchObject({ sameDeck: false, word: { id: 271 } })
  expect(new Set(pool.map(c => c.word.id)).size).toBe(400)
})

it('degrades when disabled, denied at open or unable to start a transaction', async () => {
  setIDBFactoryForTest(null)
  expect(isPackStoreSupported()).toBe(false)
  const denied = () => { throw new DOMException('', 'SecurityError') }
  setIDBFactoryForTest({ open: denied } as unknown as IDBFactory)
  setPackStoreUser(1)
  expect(await hydratePackStore(1)).toBe(false)
  expect(isPackStoreSupported()).toBe(false)
  storage = memoryIDB()
  storage.db.transaction.mockImplementation(denied)
  setIDBFactoryForTest(storage.factory)
  setPackStoreUser(1)
  expect(await hydratePackStore(1)).toBe(false)
  expect(isPackStoreSupported()).toBe(false)
  expect(await syncActiveDeckAndProgress(1, deck)).toEqual({ packUpdated: false, progressChanged: false })
  expect(fetchMock).not.toHaveBeenCalled()
})

it('does not repopulate an evicted private deck from a pending sync', async () => {
  const pending = syncActiveDeckAndProgress(1, personal)
  await evictPrivateDeckPack(1, personal.id)
  expect((await pending).packUpdated).toBe(false)
  expect(getCachedDeckPack(1, personal.id)).toBeUndefined()
  expect(calls()).not.toContain('/api/decks/2/pack')
})

it('rejects late hydration after a change of user and synchronizes a cold mutation with the saved row', async () => {
  pull = () => page(6, [progress(20, 6)])
  await syncActiveDeckAndProgress(1, personal)
  setPackStoreUser(null)
  setPackStoreUser(1)
  const pending = hydratePackStore(1)
  setPackStoreUser(2)
  expect(await pending).toBe(false)
  await hydratePackStore(2)
  expect(getCachedProgress(2, 20)).toBeUndefined()
  expect(getCachedDeckPack(2, 2)).toBeUndefined()
  setPackStoreUser(1)
  await applyLocalProgressMutation(1, { word_id: 20, is_favorite: false, sync_seq: 7 })
  expect(getCachedProgress(1, 20)).toMatchObject({ is_favorite: false, sync_seq: 7, reps: 2, status: 'learned' })
})

it('keeps new progress and its cursor unpublished on a write failure', async () => {
  await syncActiveDeckAndProgress(1, personal)
  pull = () => page(9, [progress(20, 9)])
  storage.db.transaction.mockImplementationOnce(() => { throw new DOMException('', 'QuotaExceededError') })
  expect((await syncActiveDeckAndProgress(1, personal)).progressChanged).toBe(false)
  expect(isPackStoreSupported()).toBe(false)
  expect(getCachedProgress(1, 20)).toBeUndefined()
  setIDBFactoryForTest(storage.factory)
  setPackStoreUser(1)
  await syncActiveDeckAndProgress(1, personal)
  expect(pulls().at(-1)).toBe('/api/sync/pull?since_seq=0&limit=500')
})
