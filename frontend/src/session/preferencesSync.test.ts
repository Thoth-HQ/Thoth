import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ServerPreferences } from '../types/api'
import {
  fromServerPreferences, getPreferences, hydratePreferencesFromServer, savePreferences,
  setPreferencesUser, toServerPreferences, updatePreferences,
} from './preferences'

const request = vi.fn<typeof fetch>()
const defaults = { language: 'en', autoPlay: 'all', articleColors: true, syllableBreaks: true, reviewBatchSize: 0 }
const server: ServerPreferences = {
  language: 'en', auto_play: 'off', article_colors: false, syllable_breaks: true, review_batch_size: 20,
}
const key = 'thoth.prefs.v1.1'

beforeEach(() => {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  })
  vi.stubGlobal('fetch', request.mockReset())
  setPreferencesUser(1)
})

afterEach(() => {
  setPreferencesUser(null)
  vi.unstubAllGlobals()
})

it('reads defaults and migrates legacy preferences without persisting on read', () => {
  expect(getPreferences()).toEqual(defaults)
  expect(localStorage.getItem(key)).toBeNull()
  localStorage.setItem(key, JSON.stringify({ autoPlay: 'off', syllableBreaks: false }))
  setPreferencesUser(1)
  expect(getPreferences()).toEqual({ ...defaults, autoPlay: 'off', syllableBreaks: false })
  expect(request).not.toHaveBeenCalled()
})

it.each([
  [0, 0], [10, 10], [20, 20], [50, 50], [-1, 0], [25, 0], ['10', 0], [null, 0],
])('normalizes stored batch size %j to %i', (size, expected) => {
  localStorage.setItem(key, JSON.stringify({ reviewBatchSize: size }))
  setPreferencesUser(1)
  expect(getPreferences().reviewBatchSize).toBe(expected)
})

it('hydrates only the current account and reuses an unchanged snapshot without writing to the API', () => {
  for (const id of [null, undefined, 2]) hydratePreferencesFromServer(id, server)
  hydratePreferencesFromServer(1, undefined)
  expect(getPreferences()).toEqual(defaults)
  expect(localStorage.getItem(key)).toBeNull()

  hydratePreferencesFromServer(1, server)
  const prefs = getPreferences()
  expect(prefs).toEqual({ ...defaults, autoPlay: 'off', articleColors: false, reviewBatchSize: 20 })
  expect(toServerPreferences(prefs)).toEqual(server)
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(prefs)
  hydratePreferencesFromServer(1, server)
  expect(getPreferences()).toBe(prefs)
  setPreferencesUser(2)
  hydratePreferencesFromServer(1, { ...server, review_batch_size: 50 })
  expect(getPreferences()).toEqual(defaults)
  setPreferencesUser(1)
  expect(getPreferences()).toEqual(prefs)
  expect(request).not.toHaveBeenCalled()
})

it('normalizes invalid values from the server', () => {
  expect(fromServerPreferences(JSON.parse('{"auto_play":"on","review_batch_size":30}'))).toEqual(defaults)
})

it('persists synchronously, sends only changed fields and keeps local edits offline', async () => {
  updatePreferences({ reviewBatchSize: 50 })
  request.mockRejectedValueOnce(new TypeError('offline'))
  const saving = savePreferences({ syllableBreaks: false, reviewBatchSize: 0 })
  const expected = { ...defaults, syllableBreaks: false }
  expect(getPreferences()).toEqual(expected)
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(expected)
  expect(request).toHaveBeenCalledWith('/api/preferences', expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ syllable_breaks: false, review_batch_size: 0 }),
  }))
  await expect(saving).resolves.toEqual(expected)
  expect(getPreferences()).toEqual(expected)
})

it('does not apply late PATCH responses after account switches or send signed-out changes', async () => {
  request.mockResolvedValueOnce(Response.json(server))
  const pending = savePreferences({ autoPlay: 'off', articleColors: false })
  setPreferencesUser(2)
  await pending
  expect(getPreferences()).toEqual(defaults)
  setPreferencesUser(null)
  await savePreferences({ reviewBatchSize: 10 })
  expect(request).toHaveBeenCalledTimes(1)
  setPreferencesUser(1)
  expect(getPreferences()).toEqual({ ...defaults, autoPlay: 'off', articleColors: false })
})

it('syncs the language for the signed-in user and remembers it at login', async () => {
  request.mockResolvedValueOnce(Response.json({ ...server, language: 'zh' }))
  await savePreferences({ language: 'zh' })
  expect(request).toHaveBeenCalledWith('/api/preferences', expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ language: 'zh' }),
  }))
  setPreferencesUser(2)
  expect(getPreferences().language).toBe('en')
  setPreferencesUser(null)
  expect(getPreferences().language).toBe('zh')
  setPreferencesUser(1)
  expect(getPreferences().language).toBe('zh')
  hydratePreferencesFromServer(1, server)
  expect(getPreferences().language).toBe('en')
})
