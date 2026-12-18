import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ensureUserExtrasSynced, getCachedWordNote, getSavedSentenceId, removeSavedSentenceLocal, saveNote, setExtrasUser,
  setWordNoteLocal, syncUserExtras, toggleSavedSentence, useSavedSentenceId, useWordNote,
} from './extrasStore'

const request = vi.fn<typeof fetch>()
const note = { word_id: 8, note: 'plural', updated_at: '2026-01-03' }
const sentence = { id: 21, nl: 'Ik lees.', en: 'I read.', word_id: 8, audio_url: null, source_type: 'manual', created_at: '2026-01-03' }

function mockLists() {
  request.mockResolvedValueOnce(Response.json({ items: [note] }))
    .mockResolvedValueOnce(Response.json({ items: [sentence] }))
}

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  vi.stubGlobal('fetch', request.mockReset())
  setExtrasUser(1)
})

afterEach(() => {
  cleanup()
  setExtrasUser(null)
  vi.unstubAllGlobals()
})

it('shares concurrent reads for the active account and clears both subscriptions on sign-out', async () => {
  const { result } = renderHook(() => [useWordNote(8), useSavedSentenceId(sentence.nl)])
  expect(result.current).toEqual(['', undefined])
  await syncUserExtras(2)
  expect(request).not.toHaveBeenCalled()
  mockLists()
  await act(async () => {
    const pending = syncUserExtras(1)
    expect(syncUserExtras(1)).toBe(pending)
    await pending
  })
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    '/api/notes?after_id=0&limit=100', '/api/sentences?after_id=0&limit=100',
  ])
  expect(result.current).toEqual(['plural', 21])
  act(() => setExtrasUser(1))
  expect(result.current).toEqual(['plural', 21])
  act(() => setExtrasUser(null))
  expect(result.current).toEqual(['', undefined])
})

it('hydrates every cursor page without losing items deleted on earlier pages', async () => {
  let notes = Array.from({ length: 101 }, (_, i) => ({ ...note, word_id: i + 1, note: 'note' + i }))
  const sentences = Array.from({ length: 200 }, (_, i) => ({ ...sentence, id: i + 1, nl: 'zin' + i }))
  request.mockImplementation(async url => {
    const { pathname, searchParams } = new URL(String(url), 'https://test')
    const afterId = Number(searchParams.get('after_id') ?? '0')
    if (pathname === '/api/notes') {
      const page = notes.filter(item => item.word_id > afterId).slice(0, 100)
      // Simulate concurrent deletion of note 1 between cursor pages.
      notes = notes.filter(item => item.word_id !== 1)
      return Response.json({ items: page, total: notes.length })
    }
    const page = sentences.filter(item => item.id > afterId).slice(0, 100)
    return Response.json({ items: page, total: sentences.length })
  })
  await syncUserExtras(1)
  expect(request.mock.calls.map(([url]) => url).sort()).toEqual([
    '/api/notes?after_id=0&limit=100', '/api/notes?after_id=100&limit=100',
    '/api/sentences?after_id=0&limit=100', '/api/sentences?after_id=100&limit=100', '/api/sentences?after_id=200&limit=100',
  ])
  for (const row of notes) expect(getCachedWordNote(row.word_id)).toBe(row.note)
  for (const row of sentences) expect(getSavedSentenceId(row.nl)).toBe(row.id)
})

it('caps cursor loops and does not mark truncated hydration complete', async () => {
  request.mockImplementation(async url => {
    const { pathname, searchParams } = new URL(String(url), 'https://test')
    if (pathname === '/api/sentences') return Response.json({ items: [], total: 0 })
    const afterId = Number(searchParams.get('after_id') ?? '0')
    return Response.json({
      items: Array.from({ length: 100 }, (_, i) => ({ ...note, word_id: afterId + i + 1 })),
      total: 25000,
    })
  })
  await ensureUserExtrasSynced(1)
  expect(request.mock.calls.filter(([u]) => String(u).startsWith('/api/notes')).at(-1)?.[0]).toBe(
    '/api/notes?after_id=19900&limit=100',
  )
  // Truncated read is not marked hydrated, so another ensureUserExtrasSynced retries.
  request.mockClear()
  request.mockResolvedValueOnce(Response.json({ items: [note], total: 1 }))
    .mockResolvedValueOnce(Response.json({ items: [], total: 0 }))
  await ensureUserExtrasSynced(1)
  expect(request).toHaveBeenCalledTimes(2)
  await ensureUserExtrasSynced(1)
  expect(request).toHaveBeenCalledTimes(2)
})

it('stops pagination on non-increasing cursors without marking complete', async () => {
  request.mockImplementation(async url => String(url).startsWith('/api/notes')
    ? Response.json({ items: Array(100).fill({ ...note, word_id: 5 }), total: 200 })
    : Response.json({ items: [], total: 0 }))
  await ensureUserExtrasSynced(1)
  expect(request).toHaveBeenCalledTimes(3)
  expect(request.mock.calls.filter(([u]) => String(u).startsWith('/api/notes')).map(([u]) => u)).toEqual([
    '/api/notes?after_id=0&limit=100',
    '/api/notes?after_id=5&limit=100',
  ])
  request.mockClear()
  request.mockImplementation(async () => Response.json({ items: [], total: 0 }))
  await ensureUserExtrasSynced(1)
  expect(request).toHaveBeenCalledTimes(2)
})

it('stops pagination when the account changes before the first page arrives', async () => {
  request.mockResolvedValueOnce(Response.json({ items: Array(100).fill(note), total: 101 }))
    .mockResolvedValueOnce(Response.json({ items: [] }))
  const pending = syncUserExtras(1)
  setExtrasUser(2)
  await pending
  expect(request).toHaveBeenCalledTimes(2)
  expect(getCachedWordNote(note.word_id)).toBe('')
})

it('ignores a stale sync after re-login and does not clear a newer in-flight read', async () => {
  mockLists()
  const old = syncUserExtras(1)
  setExtrasUser(null)
  setExtrasUser(1)
  let finish!: (value: Response) => void
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce(Response.json({ items: [] }))
  const fresh = syncUserExtras(1)
  await old
  expect(getCachedWordNote(8)).toBe('')
  expect(getSavedSentenceId(sentence.nl)).toBeUndefined()
  expect(syncUserExtras(1)).toBe(fresh)
  finish(Response.json({ items: [{ ...note, note: 'new' }] }))
  await fresh
  expect(getCachedWordNote(8)).toBe('new')
})

it('keeps the previous snapshot on failure and retries a complete refresh', async () => {
  mockLists()
  await syncUserExtras(1)
  request.mockResolvedValueOnce(Response.json({ items: [] })).mockRejectedValueOnce(new TypeError())
  await expect(syncUserExtras(1)).resolves.toBeUndefined()
  expect(getCachedWordNote(8)).toBe('plural')
  expect(getSavedSentenceId(sentence.nl)).toBe(21)
  request.mockImplementation(async () => Response.json({ items: [] }))
  await syncUserExtras(1)
  expect(getCachedWordNote(8)).toBe('')
  expect(getSavedSentenceId(sentence.nl)).toBeUndefined()
})

it('uses normalized server notes, including an empty note on deletion', async () => {
  const { result } = renderHook(() => useWordNote(8))
  request.mockResolvedValueOnce(Response.json(note))
    .mockResolvedValueOnce(Response.json({ ...note, note: '', updated_at: null }))
  await act(async () => { expect(await saveNote(8, ' plural ')).toEqual(note) })
  expect(result.current).toBe('plural')
  await act(async () => { await saveNote(8, '   ') })
  expect(result.current).toBe('')
})

it('toggles a trimmed sentence using the saved ID and preserves it when deletion fails', async () => {
  const input = { nl: ' Ik lees. ' }
  const { result } = renderHook(() => useSavedSentenceId(input.nl))
  request.mockResolvedValueOnce(Response.json(sentence, { status: 201 }))
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(Response.json({ deleted: true }))
  await act(async () => { expect(await toggleSavedSentence(input)).toEqual(sentence) })
  expect(result.current).toBe(21)
  await expect(toggleSavedSentence(input)).rejects.toMatchObject({ isNetwork: true })
  expect(result.current).toBe(21)
  await act(async () => { expect(await toggleSavedSentence(input)).toBeNull() })
  expect(result.current).toBeUndefined()
  expect(request).toHaveBeenLastCalledWith('/api/sentences/21', expect.objectContaining({ method: 'DELETE' }))
})

it('keeps local list edits and deletions ahead of older background reads', async () => {
  mockLists()
  await syncUserExtras(1)
  mockLists()
  const pending = syncUserExtras(1)
  setWordNoteLocal(8, 'edited')
  removeSavedSentenceLocal(' Ik lees. ')
  expect(getCachedWordNote(8)).toBe('edited')
  expect(getSavedSentenceId(sentence.nl)).toBeUndefined()
  await pending
  expect(getCachedWordNote(8)).toBe('edited')
  expect(getSavedSentenceId(sentence.nl)).toBeUndefined()
  setWordNoteLocal(8, '')
  expect(getCachedWordNote(8)).toBe('')
})

it.each([1, 2])('drops late writes after switching through sign-out to user %i', async id => {
  request.mockResolvedValueOnce(Response.json(note)).mockResolvedValueOnce(Response.json(sentence))
  const writes = Promise.all([saveNote(8, note.note), toggleSavedSentence({ nl: sentence.nl })])
  setExtrasUser(null)
  setExtrasUser(id)
  setWordNoteLocal(8, 'current')
  await writes
  expect(getCachedWordNote(8)).toBe('current')
  expect(getSavedSentenceId(sentence.nl)).toBeUndefined()
})

it('drops late sentence removals after switching user', async () => {
  mockLists()
  await syncUserExtras(1)
  let finish!: (value: Response) => void
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const pending = toggleSavedSentence({ nl: sentence.nl })
  setExtrasUser(2)
  mockLists()
  await syncUserExtras(2)
  finish(Response.json({ deleted: true }))
  await pending
  expect(getSavedSentenceId(sentence.nl)).toBe(21)
})

it('ensureUserExtrasSynced fetches once per user session and resets after switching users', async () => {
  mockLists()
  await ensureUserExtrasSynced(1)
  expect(request).toHaveBeenCalledTimes(2)
  expect(getCachedWordNote(8)).toBe('plural')
  expect(getSavedSentenceId(sentence.nl)).toBe(21)

  await ensureUserExtrasSynced(1)
  expect(request).toHaveBeenCalledTimes(2)

  setExtrasUser(2)
  request.mockResolvedValueOnce(Response.json({ items: [] })).mockResolvedValueOnce(Response.json({ items: [] }))
  await ensureUserExtrasSynced(2)
  expect(request).toHaveBeenCalledTimes(4)
  expect(getCachedWordNote(8)).toBe('')
})
