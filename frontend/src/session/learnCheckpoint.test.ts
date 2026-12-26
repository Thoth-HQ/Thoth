import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearLearnCheckpoint, learnDate, loadLearnCheckpoint, saveLearnCheckpoint, type LearnCheckpoint } from './learnCheckpoint'

const key = 'thoth.learn.checkpoint.v1'
const entry = { wordId: 7, stage: 2, sessionErrors: 1, lastExampleIndex: 0 } as const
const saved: LearnCheckpoint = {
  version: 1, userId: 3, deckId: 4, sessionVersion: 5, date: '2026-07-02', savedAt: Date.parse('2026-07-01T22:00:00Z'), queue: [entry],
}

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('round trips only compact progress for the same account, deck and Amsterdam day', () => {
  vi.spyOn(Date, 'now').mockReturnValue(saved.savedAt)
  expect(learnDate(saved.savedAt - 1)).toBe('2026-07-01')
  expect(learnDate()).toBe(saved.date)
  expect(learnDate(new Date('2026-12-01T22:30:00Z'))).toBe('2026-12-01')
  const extra = { ...saved, undoStack: [{}], queue: [{ ...entry, lemma: 'wagen', senses: [], examples: [], choices: [] }] }
  saveLearnCheckpoint(extra)
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(saved)
  expect(loadLearnCheckpoint(3, 4, 5)).toEqual(saved)
  expect(loadLearnCheckpoint(3, 4, 7)).toBeNull()
  expect(loadLearnCheckpoint(2, 4, 5)).toBeNull()
  expect(loadLearnCheckpoint(3, 1, 5)).toBeNull()
  expect(loadLearnCheckpoint(3, 4, 5, '2026-07-01')).toBeNull()
})

it('rejects corrupt JSON and malformed records', () => {
  localStorage.setItem(key, '{')
  expect(loadLearnCheckpoint(3, 4, 5, saved.date)).toBeNull()
  for (const patch of [
    { version: 2 }, { savedAt: null }, { queue: {} }, { queue: [] }, { queue: [null] },
    { queue: [{ ...entry, wordId: '7' }] }, { queue: [{ ...entry, stage: 3 }] },
    { queue: [entry, { ...entry, sessionErrors: -1 }] }, { queue: [{ ...entry, lastExampleIndex: 0.5 }] },
  ]) {
    localStorage.setItem(key, JSON.stringify({ ...saved, ...patch }))
    expect(loadLearnCheckpoint(3, 4, 5, saved.date)).toBeNull()
  }
})

it('removes the checkpoint on clear or an empty queue', () => {
  saveLearnCheckpoint(saved)
  clearLearnCheckpoint()
  expect(localStorage.getItem(key)).toBeNull()
  saveLearnCheckpoint(saved)
  saveLearnCheckpoint({ ...saved, queue: [] })
  expect(localStorage.getItem(key)).toBeNull()
})

it('tolerates unavailable storage and failed writes', () => {
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('Quota exceeded') })
  expect(() => saveLearnCheckpoint(saved)).not.toThrow()
  vi.stubGlobal('localStorage', undefined)
  expect(loadLearnCheckpoint(3, 4, 5, saved.date)).toBeNull()
  expect(() => saveLearnCheckpoint(saved)).not.toThrow()
  expect(clearLearnCheckpoint).not.toThrow()
})
