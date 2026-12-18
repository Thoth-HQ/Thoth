import { fetchDeckPack, getPacksManifest, pullProgress } from '../api/client'
import type { ActiveDeck, DeckPack, LexicalWord, ProgressItem } from '../types/api'

const DB_NAME = 'thoth-local-v1'
const DB_VERSION = 1
const stores = ['publicPacks', 'privatePacks', 'userProgress', 'userSyncState'] as const
type Store = typeof stores[number]

interface StoredPackRecord {
  deckId: number
  slug: string
  contentVersion: number
  etag: string | null
  pack: DeckPack
  updatedAt: number
}

type SyncState = { syncSeq: number; syncedOnce: boolean }
type SyncResult = { packUpdated: boolean; progressChanged: boolean }
type UserRecord<T> = T & { key: string; userId: number }
export type ProgressMutation = Pick<ProgressItem, 'word_id'> & Partial<Pick<ProgressItem,
  'status' | 'is_favorite' | 'due_at' | 'reps' | 'lapses' | 'consecutive_lapses' | 'sync_seq'
>>

let factoryOverride: IDBFactory | null | undefined
let connection: Promise<IDBDatabase> | undefined
let disabled = false
let activeUserId: number | null = null
let epoch = 0
let hydratedUserId: number | null = null
let hydratePromise: Promise<boolean> | undefined
let pullPromise: Promise<boolean> | undefined
const syncs = new Map<string, Promise<SyncResult>>()
const packGenerations = new Map<number, symbol>()
const evicted = Symbol('evicted')
const publicPacksMem = new Map<number, StoredPackRecord>()
const privatePacksMem = new Map<number, StoredPackRecord>()
const wordsById = new Map<number, LexicalWord>()
const progressByWordId = new Map<number, ProgressItem>()
let syncStateMem: SyncState = { syncSeq: 0, syncedOnce: false }

function factory() {
  return factoryOverride === undefined ? globalThis.indexedDB : factoryOverride
}

export function isPackStoreSupported(): boolean {
  try {
    return !disabled && typeof factory()?.open === 'function'
  } catch {
    disabled = true
    return false
  }
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory()!.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      try {
        const db = request.result
        db.createObjectStore('publicPacks', { keyPath: 'deckId' })
        for (const name of ['privatePacks', 'userProgress']) {
          db.createObjectStore(name, { keyPath: 'key' }).createIndex('byUser', 'userId')
        }
        db.createObjectStore('userSyncState', { keyPath: 'userId' })
      } catch (error) {
        request.transaction?.abort()
        reject(error)
      }
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => {
      request.onsuccess = () => request.result.close()
      reject(new Error('IndexedDB blocked'))
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        connection = undefined
      }
      resolve(db)
    }
  })
}

// Enqueue all requests while the transaction is active. Publish results only after commit.
async function transaction<T>(names: Store[], mode: IDBTransactionMode, run: (tx: IDBTransaction) => T) {
  if (!isPackStoreSupported()) return
  const opening = connection ??= openDatabase()
  try {
    const db = await opening
    if (connection !== opening || disabled) return
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(names, mode)
      tx.onabort = tx.onerror = () => reject(tx.error)
      try {
        const result = run(tx)
        tx.oncomplete = () => resolve(result)
      } catch (error) {
        tx.abort()
        reject(error)
      }
    })
  } catch {
    if (connection === opening) disabled = true
    return undefined
  }
}

function rebuildWords() {
  wordsById.clear()
  for (const packs of [publicPacksMem, privatePacksMem]) {
    for (const { pack } of packs.values()) {
      for (const word of pack.words) wordsById.set(word.id, word)
    }
  }
}

function resetUser(userId: number | null) {
  epoch++
  activeUserId = userId
  hydratedUserId = null
  hydratePromise = pullPromise = undefined
  syncs.clear()
  packGenerations.clear()
  privatePacksMem.clear()
  progressByWordId.clear()
  syncStateMem = { syncSeq: 0, syncedOnce: false }
  rebuildWords()
}

export function setIDBFactoryForTest(factory: IDBFactory | null | undefined) {
  void connection?.then(db => db.close(), () => {})
  connection = undefined
  factoryOverride = factory
  disabled = false
  publicPacksMem.clear()
  resetUser(null)
}

export function setPackStoreUser(userId: number | null) {
  if (userId !== null && activeUserId === userId) return
  resetUser(userId)
  if (userId !== null && isPackStoreSupported()) void hydratePackStore(userId)
}

function current(userId: number, generation: number) {
  return activeUserId === userId && epoch === generation
}

async function hydrate(userId: number, generation: number) {
  const reads = await transaction<{
    shared: IDBRequest<StoredPackRecord[]>
    personal: IDBRequest<UserRecord<StoredPackRecord>[]>
    progress: IDBRequest<UserRecord<ProgressItem>[]>
    state: IDBRequest<(SyncState & { userId: number }) | undefined>
  }>([...stores], 'readonly', tx => ({
    shared: tx.objectStore('publicPacks').getAll(),
    personal: tx.objectStore('privatePacks').index('byUser').getAll(userId),
    progress: tx.objectStore('userProgress').index('byUser').getAll(userId),
    state: tx.objectStore('userSyncState').get(userId),
  }))
  if (!reads || !current(userId, generation)) return false
  publicPacksMem.clear()
  for (const row of reads.shared.result) publicPacksMem.set(row.deckId, row)
  for (const row of reads.personal.result) {
    if (row.userId === userId && packGenerations.get(row.deckId) !== evicted) privatePacksMem.set(row.deckId, row)
  }
  for (const { key, userId: owner, ...item } of reads.progress.result) {
    if (owner === userId) progressByWordId.set(item.word_id, item)
  }
  const state = reads.state.result
  if (state?.userId === userId) syncStateMem = { syncSeq: state.syncSeq, syncedOnce: state.syncedOnce }
  rebuildWords()
  hydratedUserId = userId
  return true
}

export function hydratePackStore(userId: number): Promise<boolean> {
  if (userId !== activeUserId || !isPackStoreSupported()) return Promise.resolve(false)
  return hydratePromise ??= hydrate(userId, epoch).catch(() => false)
}

async function updatePack(userId: number, deck: ActiveDeck, generation: number, revision: symbol) {
  const id = deck.id
  const valid = () => current(userId, generation) && packGenerations.get(id) === revision
  if (!valid()) return false
  const cached = deck.is_public === false ? privatePacksMem.get(id) : publicPacksMem.get(id) ?? privatePacksMem.get(id)
  if (cached && (deck.content_version === undefined || cached.contentVersion === deck.content_version)) return false

  const { packs } = await getPacksManifest()
  if (!valid()) return false
  const entry = packs.find(p => p.deck_id === id)
  const apiUrl = `/api/decks/${id}/pack`
  const url = entry?.pack_url ?? apiUrl
  const etag = cached?.etag ?? undefined
  let response
  try {
    response = await fetchDeckPack(url, etag)
  } catch {
    if (!valid() || !url.startsWith('/packs/')) return false
    response = await fetchDeckPack(apiUrl, etag)
  }
  if (!valid() || response.status === 304) return false
  const { pack } = response
  if (pack.deck_id !== id || !Array.isArray(pack.words) || !Array.isArray(pack.word_ids) ||
      pack.words.some(word => !Number.isSafeInteger(word?.id))) return false

  // Only explicitly public content may enter the shared store.
  const shared = deck.is_public !== false && entry?.is_public !== false &&
    (deck.is_public === true || entry?.is_public === true)
  const record: StoredPackRecord = {
    deckId: id, slug: pack.slug, contentVersion: pack.content_version,
    etag: response.etag, pack, updatedAt: Date.now(),
  }
  const name = shared ? 'publicPacks' : 'privatePacks'
  const saved = await transaction([name], 'readwrite', tx => {
    if (!valid()) return false
    tx.objectStore(name).put(shared ? record : { ...record, userId, key: `${userId}:${id}` })
    return true
  })
  if (!saved || !valid()) return false
  const destination = shared ? publicPacksMem : privatePacksMem
  destination.set(id, record)
  rebuildWords()
  return true
}

function upToDate(item: ProgressItem) {
  return item.sync_seq >= (progressByWordId.get(item.word_id)?.sync_seq ?? 0)
}

function progressRow(userId: number, item: ProgressItem) {
  return { ...item, userId, key: `${userId}:${item.word_id}` }
}

async function syncProgress(userId: number, generation: number) {
  const { syncSeq, syncedOnce } = syncStateMem
  let since = syncSeq
  const items: ProgressItem[] = []
  for (let page = 0; page < 100; page++) {
    const result = await pullProgress(since, 500)
    if (!current(userId, generation) || !Number.isSafeInteger(result.next_seq) || result.next_seq < since) return false
    items.push(...result.items)
    if (result.has_more) {
      if (result.next_seq === since) return false
      since = result.next_seq
      continue
    }

    // The cursor and its entire delta commit together, including the first empty pull.
    const state = { syncSeq: result.next_seq, syncedOnce: true }
    const saved = await transaction(['userProgress', 'userSyncState'], 'readwrite', tx => {
      if (!current(userId, generation)) return false
      const progress = tx.objectStore('userProgress')
      for (const item of items) {
        if (upToDate(item)) progress.put(progressRow(userId, item))
      }
      tx.objectStore('userSyncState').put({ userId, ...state, updatedAt: Date.now() })
      return true
    })
    if (!saved || !current(userId, generation)) return false
    for (const item of items) {
      if (upToDate(item)) progressByWordId.set(item.word_id, item)
    }
    syncStateMem = state
    return items.length > 0 || !syncedOnce
  }
  return false
}

export function syncActiveDeckAndProgress(userId: number, deck: ActiveDeck): Promise<SyncResult> {
  const unchanged = { packUpdated: false, progressChanged: false }
  if (userId !== activeUserId || !isPackStoreSupported()) return Promise.resolve(unchanged)
  const generation = epoch
  const key = `${userId}:${deck.id}:${deck.content_version}`
  const pending = syncs.get(key)
  if (pending) return pending

  const revision = Symbol()
  packGenerations.set(deck.id, revision)
  const request = hydratePackStore(userId).then(async ready => {
    if (!ready || !current(userId, generation)) return unchanged
    pullPromise ??= syncProgress(userId, generation).catch(() => false).finally(() => {
      if (current(userId, generation)) pullPromise = undefined
    })
    const [packUpdated, progressChanged] = await Promise.all([
      updatePack(userId, deck, generation, revision).catch(() => false), pullPromise,
    ])
    return current(userId, generation) ? { packUpdated, progressChanged } : unchanged
  }).finally(() => {
    if (syncs.get(key) === request) syncs.delete(key)
  })
  syncs.set(key, request)
  return request
}

export async function applyLocalProgressMutation(userId: number, mutation: ProgressMutation) {
  const generation = epoch
  if (userId !== activeUserId || !isPackStoreSupported()) return
  if (hydratedUserId !== userId && !await hydratePackStore(userId)) return
  if (!current(userId, generation)) return
  const previous = progressByWordId.get(mutation.word_id)
  if (previous && mutation.sync_seq !== undefined && mutation.sync_seq < previous.sync_seq) return
  const item: ProgressItem = {
    word_id: mutation.word_id,
    status: mutation.status ?? previous?.status ?? 'new',
    is_favorite: mutation.is_favorite ?? previous?.is_favorite ?? false,
    due_at: mutation.due_at === undefined ? previous?.due_at ?? null : mutation.due_at,
    reps: mutation.reps ?? previous?.reps ?? 0,
    lapses: mutation.lapses ?? previous?.lapses ?? 0,
    consecutive_lapses: mutation.consecutive_lapses ?? previous?.consecutive_lapses ?? 0,
    sync_seq: mutation.sync_seq ?? previous?.sync_seq ?? 0,
    updated_at: new Date().toISOString(),
  }
  progressByWordId.set(item.word_id, item)
  // A single write cannot advance the pull cursor past unseen changes on other devices.
  await transaction(['userProgress'], 'readwrite', tx => {
    tx.objectStore('userProgress').put(progressRow(userId, item))
  })
}

export async function evictPrivateDeckPack(userId: number, deckId: number): Promise<void> {
  if (userId === activeUserId) {
    packGenerations.set(deckId, evicted)
    privatePacksMem.delete(deckId)
    rebuildWords()
  }
  await transaction(['privatePacks'], 'readwrite', tx => {
    tx.objectStore('privatePacks').delete(`${userId}:${deckId}`)
  })
}

export async function clearUserPackData(userId: number): Promise<void> {
  if (userId === activeUserId) resetUser(userId)
  await transaction(['privatePacks', 'userProgress', 'userSyncState'], 'readwrite', tx => {
    for (const name of ['privatePacks', 'userProgress']) {
      const store = tx.objectStore(name)
      const keys = store.index('byUser').getAllKeys(userId)
      keys.onsuccess = () => {
        for (const key of keys.result) store.delete(key)
      }
    }
    tx.objectStore('userSyncState').delete(userId)
  })
}

export function getCachedDeckPack(userId: number, deckId: number) {
  if (userId === activeUserId) return (privatePacksMem.get(deckId) ?? publicPacksMem.get(deckId))?.pack
}

export function getCachedWord(userId: number, wordId: number) {
  if (userId === activeUserId) return wordsById.get(wordId)
}

export function getCachedProgress(userId: number, wordId: number) {
  if (userId === activeUserId) return progressByWordId.get(wordId)
}

export function hasAnyCachedPack(userId: number) {
  return userId === activeUserId && (publicPacksMem.size > 0 || privatePacksMem.size > 0)
}

export function isUserProgressSynced(userId: number) {
  return userId === activeUserId && syncStateMem.syncedOnce
}

export function getAllCachedWords(userId: number, activeDeckId = 0): { word: LexicalWord; sameDeck: boolean }[] {
  if (userId !== activeUserId) return []
  const pool: { word: LexicalWord; sameDeck: boolean }[] = []
  const activeIds = new Set<number>()
  for (const word of getCachedDeckPack(userId, activeDeckId)?.words ?? []) {
    if (activeIds.has(word.id)) continue
    activeIds.add(word.id)
    pool.push({ word, sameDeck: true })
  }
  for (const word of wordsById.values()) {
    if (!activeIds.has(word.id)) pool.push({ word, sameDeck: false })
  }
  return pool
}

export function getCachedDistractorPool(userId: number, activeDeckId: number) {
  const pool: { word: LexicalWord; sameDeck: boolean }[] = []
  if (userId !== activeUserId) return pool
  const sameDeck = new Set<number>()
  for (const word of getCachedDeckPack(userId, activeDeckId)?.words ?? []) {
    if (sameDeck.has(word.id)) continue
    sameDeck.add(word.id)
    if (pool.length < 250) pool.push({ word, sameDeck: true })
  }
  const limit = pool.length + 150
  for (const word of wordsById.values()) {
    if (!sameDeck.has(word.id)) pool.push({ word, sameDeck: false })
    if (pool.length === limit) break
  }
  return pool
}
