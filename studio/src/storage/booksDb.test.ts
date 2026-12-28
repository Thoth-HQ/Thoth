import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearBooksForUser,
  deleteBookForUser,
  getBookForUser,
  listBooksForUser,
  resetMemoryBooksForTest,
  saveBookForUser,
  updateBookProgress,
} from './booksDb.ts'

describe('booksDb local storage', () => {
  beforeEach(() => {
    resetMemoryBooksForTest()
  })

  it('partitions books strictly by userId', async () => {
    await saveBookForUser('user-a', {
      id: 'b1',
      kind: 'epub',
      title: 'Het Diner',
      createdAt: '2026-12-28T10:00:00Z',
      updatedAt: '2026-12-28T10:00:00Z',
      chapters: [{ id: 'ch-1', title: 'Hoofdstuk 1', paragraphs: ['Wij aten samen.'] }],
      chapterIndex: 0,
      bookmarks: [],
      progressRatio: 0,
    })
    await saveBookForUser('user-b', {
      id: 'b2',
      kind: 'txt',
      title: 'Korte Tekst',
      createdAt: '2026-12-28T11:00:00Z',
      updatedAt: '2026-12-28T11:00:00Z',
      chapters: [{ id: 'ch-1', title: 'Korte Tekst', paragraphs: ['Goedemorgen.'] }],
      chapterIndex: 0,
      bookmarks: [],
      progressRatio: 0,
    })

    const userABooks = await listBooksForUser('user-a')
    const userBBooks = await listBooksForUser('user-b')

    expect(userABooks.map(b => b.title)).toEqual(['Het Diner'])
    expect(userBBooks.map(b => b.title)).toEqual(['Korte Tekst'])
    expect(await getBookForUser('user-b', 'b1')).toBeNull()
  })

  it('updates chapter progress, deletes individual books, and clears a user partition', async () => {
    await saveBookForUser('user-a', {
      id: 'b1',
      kind: 'epub',
      title: 'Boek Een',
      createdAt: '2026-12-28T10:00:00Z',
      updatedAt: '2026-12-28T10:00:00Z',
      chapters: [
        { id: 'ch-1', title: 'Ch 1', paragraphs: ['Een.'] },
        { id: 'ch-2', title: 'Ch 2', paragraphs: ['Twee.'] },
      ],
      chapterIndex: 0,
      bookmarks: [],
      progressRatio: 0,
    })

    const updated = await updateBookProgress('user-a', 'b1', {
      chapterIndex: 1,
      progressRatio: 1,
      bookmarks: [1],
    })
    expect(updated?.chapterIndex).toBe(1)
    expect(updated?.bookmarks).toEqual([1])

    await deleteBookForUser('user-a', 'b1')
    expect(await listBooksForUser('user-a')).toHaveLength(0)

    await saveBookForUser('demo-user', {
      id: 'd1',
      kind: 'txt',
      title: 'Demo',
      createdAt: '2026-12-28T10:00:00Z',
      updatedAt: '2026-12-28T10:00:00Z',
      chapters: [{ id: 'ch-1', title: 'Demo', paragraphs: ['Hallo.'] }],
      chapterIndex: 0,
      bookmarks: [],
      progressRatio: 0,
    })
    await clearBooksForUser('demo-user')
    expect(await listBooksForUser('demo-user')).toHaveLength(0)
  })
})
