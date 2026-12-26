import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, it } from 'vitest'
import { createCaptureStore } from './captureStore'

const input = {
  category: 'menu' as const, extracted_text: 'soep', context: '', enhanced: false,
  words: [], imageBlob: new Blob(['photo']),
}

it('expires exactly after 168 hours even after edits and prunes the stored blob', async () => {
  const factory = new IDBFactory()
  let now = Date.parse('2026-03-26T12:00:00Z')
  const store = createCaptureStore(factory, () => now)
  const first = await store.saveCapture(1, input)
  now += 168 * 3600000 - 1
  const edited = await store.saveCapture(1, { ...input, extracted_text: 'eten' }, first)
  expect(edited.expiresAt).toBe(now + 1)
  expect(await store.listCaptures(1)).toMatchObject([{ extracted_text: 'eten' }])
  now++
  expect(await store.listCaptures(1)).toEqual([])
  await store.pruneExpiredCaptures()
  now--
  expect(await store.listCaptures(1)).toEqual([])
})

it('isolates reads, edits, deletes and reset by account', async () => {
  const store = createCaptureStore(new IDBFactory())
  const a = await store.saveCapture(1, input)
  expect(a.key).toBe('1:' + a.id)
  await store.saveCapture(2, input)
  await store.deleteCapture(2, a.id)
  await expect(store.saveCapture(2, input, a)).rejects.toThrow()
  expect(await store.listCaptures(1)).toHaveLength(1)
  await store.clearUserCaptures(2)
  expect(await store.listCaptures(2)).toEqual([])
  expect(await store.listCaptures(1)).toHaveLength(1)
  await store.deleteCapture(1, a.id)
  expect(await store.listCaptures(1)).toEqual([])
})

it('reports unavailable storage without persisting elsewhere', async () => {
  await expect(createCaptureStore(null).listCaptures(1)).rejects.toThrow('Storage unavailable')
})
