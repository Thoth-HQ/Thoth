import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { audioPlayer } from '../audio/player'
import { setCacheUser } from '../session/cache'
import { setPreferencesUser, updatePreferences } from '../session/preferences'
import { ClozePage } from './ClozePage'

const request = vi.fn<typeof fetch>()

beforeEach(() => {
  setCacheUser(null)
  setCacheUser(1)
  request.mockReset()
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
  vi.spyOn(audioPlayer, 'play').mockResolvedValue()
})

afterEach(() => {
  cleanup()
  setPreferencesUser(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('runs separable-verb cloze without calling sprint finish and forwards attempts', async () => {
  request.mockImplementation(async url => {
    if (String(url).startsWith('/api/practice/cloze')) {
      return Response.json({
        items: [{
          source_type: 'sentence',
          source_id: 9,
          word_id: 20,
          target_kind: 'word',
          target_key: 'word:opbellen',
          lemma: 'opbellen',
          article: null,
          en: 'I call you.',
          nl: 'Ik bel je op.',
          blanks: [
            { start: 3, end: 6, answer: 'bel', kind: 'stem' },
            { start: 10, end: 12, answer: 'op', kind: 'particle' },
          ],
          audio_url: null,
          prompt_hash: 'cloze-hash-1',
          degraded_single_blank: false,
        }],
      })
    }
    return Response.json({ recorded: true, already_recorded: false, target_id: 4, skill: 'cloze', mistake_state: '' })
  })

  render(
    <MemoryRouter initialEntries={['/practice/cloze?source=sentences&sentence_id=9&from=library-sentences']}>
      <ClozePage userId={1} />
    </MemoryRouter>,
  )

  await screen.findByLabelText('Verb stem')
  expect(screen.getByRole('link', { name: 'Back to Sentences' })).toHaveAttribute('href', '/library?view=sentences')
  expect(request.mock.calls[0][0]).toBe('/api/practice/cloze?source=sentences&limit=10&sentence_id=9')

  fireEvent.change(screen.getByLabelText('Verb stem'), { target: { value: 'bel' } })
  fireEvent.change(screen.getByLabelText('Verb particle'), { target: { value: 'op' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))

  expect(screen.getByText('Correct')).toBeVisible()
  await waitFor(() => expect(request.mock.calls.some(([u]) => u === '/api/practice/attempts')).toBe(true))
  const attemptCall = request.mock.calls.find(([u]) => u === '/api/practice/attempts')!
  expect(JSON.parse(String(attemptCall[1]?.body))).toMatchObject({
    target_kind: 'word',
    target_key: 'word:opbellen',
    word_id: 20,
    skill: 'cloze',
    exercise_type: 'cloze',
    prompt_hash: 'cloze-hash-1',
    correct: true,
  })

  fireEvent.click(screen.getByRole('button', { name: 'Finish' }))
  await screen.findByRole('heading', { name: '1 / 1' })
  expect(request.mock.calls.some(([u]) => String(u).includes('/sprint/finish'))).toBe(false)
})

it('shows clean empty state with Saved sentences action', async () => {
  request.mockResolvedValueOnce(Response.json({ items: [] }))

  render(
    <MemoryRouter initialEntries={['/practice/cloze']}>
      <ClozePage userId={1} />
    </MemoryRouter>,
  )

  await screen.findByRole('heading', { name: 'No cloze sentences yet' })
  expect(screen.getByRole('link', { name: 'Saved sentences' })).toHaveAttribute('href', '/library?view=sentences')
  expect(screen.getByRole('link', { name: 'Back to Practice' })).toHaveAttribute('href', '/practice')
})
