import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getPreferences, setPreferencesUser, updatePreferences, usePreferences } from './preferences'

function Probe() {
  const prefs = usePreferences()
  return (
    <div>
      <span data-testid="autoplay">{prefs.autoPlay}</span>
      <span data-testid="colors">{String(prefs.articleColors)}</span>
      <span data-testid="syllables">{String(prefs.syllableBreaks)}</span>
    </div>
  )
}

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
    get length() { return storage.size },
  })
  setPreferencesUser(null)
})

afterEach(() => {
  cleanup()
  setPreferencesUser(null)
  vi.unstubAllGlobals()
})

it('starts with defaults without writing to localStorage on read', () => {
  setPreferencesUser(1)
  expect(getPreferences()).toEqual({ language: 'en', autoPlay: 'all', articleColors: true, syllableBreaks: true, reviewBatchSize: 0 })
  expect(localStorage.length).toBe(0)
})

it('isolates persisted preferences per user and recovers from invalid JSON', () => {
  setPreferencesUser(1)
  updatePreferences({ autoPlay: 'off', articleColors: false })
  expect(JSON.parse(localStorage.getItem('thoth.prefs.v1.1')!)).toEqual({
    language: 'en', autoPlay: 'off',
    articleColors: false,
    syllableBreaks: true,
    reviewBatchSize: 0,
  })

  setPreferencesUser(2)
  expect(getPreferences()).toEqual({ language: 'en', autoPlay: 'all', articleColors: true, syllableBreaks: true, reviewBatchSize: 0 })

  localStorage.setItem('thoth.prefs.v1.2', '{broken')
  setPreferencesUser(2)
  expect(getPreferences()).toEqual({ language: 'en', autoPlay: 'all', articleColors: true, syllableBreaks: true, reviewBatchSize: 0 })

  setPreferencesUser(1)
  expect(getPreferences()).toEqual({ language: 'en', autoPlay: 'off', articleColors: false, syllableBreaks: true, reviewBatchSize: 0 })
})

it('updates subscribed components reactively across edits and user switches', () => {
  setPreferencesUser(1)
  render(<Probe />)
  expect(screen.getByTestId('autoplay')).toHaveTextContent('all')
  expect(screen.getByTestId('colors')).toHaveTextContent('true')
  expect(screen.getByTestId('syllables')).toHaveTextContent('true')

  act(() => {
    updatePreferences({ syllableBreaks: false })
  })
  expect(screen.getByTestId('syllables')).toHaveTextContent('false')

  act(() => {
    setPreferencesUser(null)
  })
  expect(screen.getByTestId('autoplay')).toHaveTextContent('all')
  expect(screen.getByTestId('syllables')).toHaveTextContent('true')
})
