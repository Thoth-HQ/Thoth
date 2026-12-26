import type { CaptureAnalysis } from '../types/api'

type CaptureInput = CaptureAnalysis & { imageBlob: Blob; enhanced: boolean }
export type LocalCapture = CaptureInput & {
  key: string
  id: string
  userId: number
  createdAt: number
  updatedAt: number
  expiresAt: number
}

const lifetime = 168 * 60 * 60 * 1000

export function createCaptureStore(factory?: IDBFactory | null, clock = () => Date.now()) {
  function open() {
    return new Promise<IDBDatabase>((resolve, reject) => {
      const storage = factory === undefined ? globalThis.indexedDB : factory
      if (!storage) throw new Error('Storage unavailable')
      const request = storage.open('thoth-captures-v1', 1)
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('captures', { keyPath: 'key' })
        store.createIndex('byUser', 'userId')
        store.createIndex('byExpiresAt', 'expiresAt')
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('Storage unavailable'))
      request.onblocked = () => reject(new Error('Storage unavailable'))
    })
  }

  async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>) {
    const db = await open()
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction('captures', mode)
        tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Storage unavailable'))
        const request = work(tx.objectStore('captures'))
        tx.oncomplete = () => resolve(request.result)
      })
    } finally {
      db.close()
    }
  }

  async function removeBy(index: string, range: IDBKeyRange | number) {
    await run('readwrite', store => {
      const request = store.index(index).openKeyCursor(range)
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        store.delete(cursor.primaryKey)
        cursor.continue()
      }
      return request
    })
  }

  async function pruneExpiredCaptures(now = clock()) {
    await removeBy('byExpiresAt', IDBKeyRange.upperBound(now))
  }

  async function saveCapture(userId: number, input: CaptureInput, previous?: LocalCapture) {
    await pruneExpiredCaptures()
    const now = clock()
    if (previous && (previous.userId !== userId || previous.expiresAt <= now)) throw new Error('Capture unavailable')
    const id = previous?.id ?? crypto.randomUUID()
    const createdAt = previous?.createdAt ?? now
    const record = { ...input, key: userId + ':' + id, id, userId, createdAt, updatedAt: now, expiresAt: createdAt + lifetime }
    await run('readwrite', store => store.put(record))
    return record
  }

  async function listCaptures(userId: number) {
    const records: LocalCapture[] = await run('readonly', store => store.index('byUser').getAll(userId))
    const now = clock()
    return records.filter(item => item.userId === userId && item.expiresAt > now).sort((a, b) => b.createdAt - a.createdAt)
  }

  return {
    saveCapture, listCaptures, pruneExpiredCaptures,
    deleteCapture: (userId: number, id: string) => run('readwrite', store => store.delete(userId + ':' + id)),
    clearUserCaptures: (userId: number) => removeBy('byUser', userId),
  }
}

let activeStore = createCaptureStore()

export function setCaptureStoreForTest(factory?: IDBFactory | null, clock?: () => number) {
  activeStore = createCaptureStore(factory, clock)
}

export const saveCapture = (...args: Parameters<ReturnType<typeof createCaptureStore>['saveCapture']>) =>
  activeStore.saveCapture(...args)
export const listCaptures = (...args: Parameters<ReturnType<typeof createCaptureStore>['listCaptures']>) =>
  activeStore.listCaptures(...args)
export const pruneExpiredCaptures = (...args: Parameters<ReturnType<typeof createCaptureStore>['pruneExpiredCaptures']>) =>
  activeStore.pruneExpiredCaptures(...args)
export const deleteCapture = (...args: Parameters<ReturnType<typeof createCaptureStore>['deleteCapture']>) =>
  activeStore.deleteCapture(...args)
export const clearUserCaptures = (...args: Parameters<ReturnType<typeof createCaptureStore>['clearUserCaptures']>) =>
  activeStore.clearUserCaptures(...args)
