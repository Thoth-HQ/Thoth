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
    recorded: true, already_recorded: false, target_id: 9, skill: 'word_order', mistake_state: 'open',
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

it('reports grammar word_order attempts without word_id and skips sprint finish', async () => {
  render(<MemoryRouter><WordOrderPracticePage userId={1} /></MemoryRouter>)
  expect(screen.getByText('1 / 10')).toBeVisible()
  expect(screen.getByText('Morgen')).toBeVisible()

  const bank = within(screen.getByRole('group', { name: 'Available words' }))
  for (const token of ['ik', 'ga', 'naar', 'Amsterdam']) {
    fireEvent.click(bank.getByRole('button', { name: token }))
  }
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))

  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  expect(request.mock.calls[0][0]).toBe('/api/practice/attempts')
  const body = JSON.parse(String(request.mock.calls[0][1]?.body))
  expect(body).toMatchObject({
    target_kind: 'grammar',
    target_key: 'grammar:nl.v2.time_fronting',
    skill: 'word_order',
    exercise_type: 'token_order',
    prompt_hash: 'v2-time-1',
    correct: false,
    error_code: 'v2_order',
  })
  expect(body).not.toHaveProperty('word_id')
  expect(request.mock.calls.some(([u]) => String(u).includes('/sprint/finish'))).toBe(false)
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
