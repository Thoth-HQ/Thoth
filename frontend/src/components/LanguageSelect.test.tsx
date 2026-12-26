import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setPreferencesUser, updatePreferences } from '../session/preferences'
import { LanguageSelect } from './LanguageSelect'

const request = vi.fn<typeof fetch>()

beforeEach(() => {
  request.mockReset()
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
    get length() { return storage.size },
  })
  vi.stubGlobal('fetch', request)
  setPreferencesUser(null)
})

afterEach(() => {
  cleanup()
  setPreferencesUser(null)
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('switches unauthenticated language via dropdown without calling API', () => {
  const onChange = vi.fn()
  render(<LanguageSelect onChange={onChange} />)
  const select = screen.getByRole('combobox', { name: 'Language' })
  expect(select).toHaveValue('en')

  fireEvent.change(select, { target: { value: 'zh' } })
  expect(screen.getByRole('combobox', { name: '语言' })).toHaveValue('zh')
  expect(localStorage.getItem('thoth.lang.v1')).toBe('zh')
  expect(onChange).toHaveBeenCalledWith('zh')
  expect(request).not.toHaveBeenCalled()
})

it('syncs language changes to server preferences when signed in', async () => {
  setPreferencesUser(7)
  updatePreferences({ language: 'en' })
  request.mockResolvedValueOnce(Response.json({
    language: 'zh', auto_play: 'all', article_colors: true, syllable_breaks: true, review_batch_size: 0,
  }))

  render(<LanguageSelect surface="paper" />)
  const select = screen.getByRole('combobox', { name: 'Language' })
  fireEvent.change(select, { target: { value: 'zh' } })

  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  expect(request.mock.calls[0][0]).toBe('/api/preferences')
  expect(request.mock.calls[0][1]?.method).toBe('PATCH')
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ language: 'zh' })
})
