import type { LocalBookRecord } from '../types.ts'

export const BOOKS_DB_NAME = 'thoth-studio-books-v1'
const BOOKS_STORE_NAME = 'books'
const BOOKS_DB_VERSION = 1

export class BooksStorageError extends Error {
  constructor(
    public readonly code: 'quota' | 'storage',
    message: string,
  ) {
    super(message)
    this.name = 'BooksStorageError'
  }
}

// In-memory fallback used in environments without IndexedDB (e.g. headless jsdom tests)
const memoryBooks = new Map<string, LocalBookRecord>()

function hasIndexedDB(): boolean {
  return typeof globalThis !== 'undefined' && typeof globalThis.indexedDB !== 'undefined' && globalThis.indexedDB !== null
}

function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = 'name' in error ? String((error as { name?: unknown }).name) : ''
  const code = 'code' in error ? Number((error as { code?: unknown }).code) : 0
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    code === 22 ||
    code === 1014
  )
}

function makeBookKey(userId: string, id: string): string {
  return `${userId}:${id}`
}

function openBooksDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open(BOOKS_DB_NAME, BOOKS_DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(BOOKS_STORE_NAME)) {
        const store = db.createObjectStore(BOOKS_STORE_NAME, { keyPath: 'key' })
        store.createIndex('by_user', 'userId', { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'))
  })
}

export async function listBooksForUser(userId: string): Promise<LocalBookRecord[]> {
  if (!hasIndexedDB()) {
    return Array.from(memoryBooks.values())
      .filter(book => book.userId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
  const db = await openBooksDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOOKS_STORE_NAME, 'readonly')
    const index = tx.objectStore(BOOKS_STORE_NAME).index('by_user')
    const req = index.getAll(IDBKeyRange.only(userId))
    req.onsuccess = () => {
      const rows = (req.result as LocalBookRecord[]) ?? []
      rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      resolve(rows)
    }
    req.onerror = () => reject(new BooksStorageError('storage', req.error?.message || 'Failed to list books'))
  })
}

export async function getBookForUser(userId: string, id: string): Promise<LocalBookRecord | null> {
  const key = makeBookKey(userId, id)
  if (!hasIndexedDB()) {
    return memoryBooks.get(key) ?? null
  }
  const db = await openBooksDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOOKS_STORE_NAME, 'readonly')
    const req = tx.objectStore(BOOKS_STORE_NAME).get(key)
    req.onsuccess = () => resolve((req.result as LocalBookRecord | undefined) ?? null)
    req.onerror = () => reject(new BooksStorageError('storage', req.error?.message || 'Failed to read book'))
  })
}

export async function saveBookForUser(
  userId: string,
  book: Omit<LocalBookRecord, 'key' | 'userId'>,
): Promise<LocalBookRecord> {
  const record: LocalBookRecord = {
    ...book,
    userId,
    key: makeBookKey(userId, book.id),
  }
  if (!hasIndexedDB()) {
    memoryBooks.set(record.key, record)
    return record
  }
  const db = await openBooksDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOOKS_STORE_NAME, 'readwrite')
    tx.objectStore(BOOKS_STORE_NAME).put(record)
    tx.oncomplete = () => resolve(record)
    tx.onerror = () => {
      const err = tx.error
      if (isQuotaError(err)) {
        reject(new BooksStorageError('quota', 'Browser storage quota exceeded'))
        return
      }
      reject(new BooksStorageError('storage', err?.message || 'Failed to save book'))
    }
    tx.onabort = () => {
      const err = tx.error
      if (isQuotaError(err)) {
        reject(new BooksStorageError('quota', 'Browser storage quota exceeded'))
        return
      }
      reject(new BooksStorageError('storage', err?.message || 'Storage transaction aborted'))
    }
  })
}

export async function updateBookProgress(
  userId: string,
  id: string,
  patch: Partial<Pick<LocalBookRecord, 'chapterIndex' | 'progressRatio' | 'bookmarks' | 'cues' | 'audioPositionSec'>>,
): Promise<LocalBookRecord | null> {
  const existing = await getBookForUser(userId, id)
  if (!existing) return null
  const updated: LocalBookRecord = {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString(),
  }
  return saveBookForUser(userId, updated)
}

export async function deleteBookForUser(userId: string, id: string): Promise<void> {
  const key = makeBookKey(userId, id)
  if (!hasIndexedDB()) {
    memoryBooks.delete(key)
    return
  }
  const db = await openBooksDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOOKS_STORE_NAME, 'readwrite')
    tx.objectStore(BOOKS_STORE_NAME).delete(key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(new BooksStorageError('storage', tx.error?.message || 'Failed to delete book'))
  })
}

export async function clearBooksForUser(userId: string): Promise<void> {
  if (!hasIndexedDB()) {
    for (const [key, item] of memoryBooks.entries()) {
      if (item.userId === userId) memoryBooks.delete(key)
    }
    return
  }
  const items = await listBooksForUser(userId)
  if (items.length === 0) return
  const db = await openBooksDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOOKS_STORE_NAME, 'readwrite')
    const store = tx.objectStore(BOOKS_STORE_NAME)
    for (const item of items) {
      store.delete(item.key)
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(new BooksStorageError('storage', tx.error?.message || 'Failed to clear books'))
  })
}

export function resetMemoryBooksForTest(): void {
  memoryBooks.clear()
}
