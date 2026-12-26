import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { audioPlayer } from '../audio/player'
import { setPreferencesUser, updatePreferences } from '../session/preferences'
import { SeparableVerbsPracticePage, WordOrderPracticePage } from './GrammarPracticePage'

const request = vi.fn<typeof fetch>()

beforeEach(() => {
  request.mockReset().mockResolvedValue(Response.json({
    recorded: true, already_recorded: false, study_seconds: 1,
  }))
  vi.stubGlobal('fetch', request)
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  setPreferencesUser(null)
  setPreferencesUser(1)
  updatePreferences({ autoPlay: 'off' })
  vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  setPreferencesUser(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('saves one grammar round with a unique idempotency key', async () => {
  render(<MemoryRouter><WordOrderPracticePage userId={1} /></MemoryRouter>)
  expect(screen.getByText('1 / 10')).toBeVisible()
  expect(screen.getByText('Morgen')).toBeVisible()

  const bank = within(screen.getByRole('group', { name: 'Available words' }))
  for (const token of ['ik', 'ga', 'naar', 'Amsterdam']) {
    fireEvent.click(bank.getByRole('button', { name: token }))
  }
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))

  expect(request).not.toHaveBeenCalled()
  for (let i = 1; i < 10; i++) {
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show answer' }))
  }
  fireEvent.click(screen.getByRole('button', { name: 'Finish' }))
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  const [url, init] = request.mock.calls[0]
  expect(url).toBe('/api/practice/sprint/finish')
  expect(new Headers(init?.headers).get('Idempotency-Key')).toBeTruthy()
  expect(JSON.parse(String(init?.body))).toEqual({ total: 10, correct: 0, duration_ms: expect.any(Number) })
})

it('renders separable verb prompts and accepts alternate order', async () => {
  render(<MemoryRouter><SeparableVerbsPracticePage userId={1} /></MemoryRouter>)
  expect(screen.getByText('1 / 10')).toBeVisible()
  const bank = within(screen.getByRole('group', { name: 'Available words' }))
  for (const token of ['bel', 'je', 'morgen', 'op']) {
    fireEvent.click(bank.getByRole('button', { name: token }))
  }
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))
  expect(screen.getByText('Correct')).toBeVisible()
  expect(screen.getByText('Ik bel je morgen op.')).toBeVisible()
})
