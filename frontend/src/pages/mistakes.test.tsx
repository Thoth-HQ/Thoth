import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { audioPlayer } from '../audio/player'
import type { MistakeItem } from '../types/api'
import { MistakesPage } from './MistakesPage'

const request = vi.fn<typeof fetch>()

const articleMistake: MistakeItem = {
  target_id: 1,
  target_kind: 'word',
  target_key: 'word:fiets',
  skill: 'article',
  word_id: 10,
  lemma: 'fiets',
  article: 'de',
  en: 'bicycle',
  audio_word_url: null,
  state: 'open',
  last_error_code: 'wrong_article',
  last_prompt_hash: 'article:10:fiets',
  sample_prompt: { lemma: 'fiets', article: 'de', en: 'bicycle', syllables: null },
  lapse_count: 1,
  updated_at: '2026-12-22T12:00:00Z',
  alternate_examples: [],
}

const clozeMistake: MistakeItem = {
  target_id: 2,
  target_kind: 'word',
  target_key: 'word:opbellen',
  skill: 'cloze',
  word_id: 20,
  lemma: 'opbellen',
  article: null,
  en: 'to call',
  audio_word_url: null,
  state: 'open',
  last_error_code: 'wrong_cloze',
  last_prompt_hash: 'old-hash',
  sample_prompt: { nl: 'Ik bel je op.', en: 'I call you.', blanks: [{ start: 3, end: 6, answer: 'bel', kind: 'stem' }] },
  lapse_count: 1,
  updated_at: '2026-12-22T12:01:00Z',
  alternate_examples: [{
    nl: 'Hij belt mij morgen.',
    en: 'He calls me tomorrow.',
    target_forms: ['belt'],
    audio_url: null,
    prompt_hash: 'alt-hash-2',
  }],
}

beforeEach(() => {
  request.mockReset()
  vi.stubGlobal('fetch', request)
  vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => {})
  vi.spyOn(audioPlayer, 'play').mockResolvedValue()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('shows Cleared once for same-prompt open answer, resolves alternate-context cloze, and verifies clearing item without sprint finish', async () => {
  const attempts: Record<string, unknown>[] = []
  request.mockImplementation(async (url, init) => {
    if (url === '/api/practice/mistakes?limit=10') {
      return Response.json({
        items: [articleMistake, clozeMistake, { ...articleMistake, target_id: 3, target_key: 'word:tafel', lemma: 'tafel', state: 'clearing', last_prompt_hash: 'article:12:tafel' }],
        total: 3,
      })
    }
    if (url === '/api/practice/attempts') {
      const body = JSON.parse(String(init?.body))
      attempts.push(body)
      const state = body.prompt_hash === 'article:10:fiets' ? 'clearing' : 'resolved'
      return Response.json({ recorded: true, already_recorded: false, target_id: 1, skill: body.skill, mistake_state: state })
    }
    return Response.json({})
  })

  render(<MemoryRouter><MistakesPage /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'fiets' })
  fireEvent.click(screen.getByRole('button', { name: 'de' }))
  await screen.findByText('Cleared once')
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))

  await screen.findByText('He calls me tomorrow.')
  fireEvent.change(screen.getByLabelText('Fill in the blank'), { target: { value: 'belt' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))
  await screen.findByText('Resolved')
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))

  await screen.findByRole('heading', { name: 'tafel' })
  fireEvent.click(screen.getByRole('button', { name: 'de' }))
  await screen.findByText('Resolved')
  fireEvent.click(screen.getByRole('button', { name: 'Finish' }))

  await screen.findByRole('heading', { name: '2 resolved' })
  expect(attempts.map(a => a.prompt_hash)).toEqual([
    'article:10:fiets',
    'alt-hash-2',
    'mistakes:verify:article:12:tafel',
  ])
  expect(request.mock.calls.some(([u]) => String(u).includes('/sprint/finish'))).toBe(false)
})

it('dismisses an active mistake and removes it from the queue', async () => {
  request.mockImplementation(async url => {
    if (url === '/api/practice/mistakes?limit=10') {
      return Response.json({ items: [articleMistake], total: 1 })
    }
    if (url === '/api/practice/mistakes/dismiss') {
      return Response.json({ target_id: 1, skill: 'article', state: 'dismissed' })
    }
    return Response.json({})
  })

  render(<MemoryRouter><MistakesPage /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'fiets' })
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Mistakes cleared' })).toBeVisible())
  const dismissCall = request.mock.calls.find(([u]) => u === '/api/practice/mistakes/dismiss')!
  expect(JSON.parse(String(dismissCall[1]?.body))).toEqual({ target_id: 1, skill: 'article' })
})

it('surfaces inline error when attempt saving fails without blocking progression', async () => {
  request.mockImplementation(async url => {
    if (url === '/api/practice/mistakes?limit=10') return Response.json({ items: [articleMistake], total: 1 })
    return Response.json({}, { status: 503 })
  })

  render(<MemoryRouter><MistakesPage /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'fiets' })
  fireEvent.click(screen.getByRole('button', { name: 'de' }))
  await screen.findByText('Could not save attempt')
  fireEvent.click(screen.getByRole('button', { name: 'Finish' }))
  await screen.findByRole('heading', { name: '0 resolved' })
})

it('serves an alternate grammar prompt for word_order mistakes and resolves it without word_id', async () => {
  const grammarMistake: MistakeItem = {
    target_id: 42,
    target_kind: 'grammar',
    target_key: 'grammar:nl.v2.time_fronting',
    skill: 'word_order',
    word_id: null,
    lemma: '',
    article: null,
    en: '',
    audio_word_url: null,
    state: 'open',
    last_error_code: 'v2_order',
    last_prompt_hash: 'v2-time-1',
    sample_prompt: {},
    lapse_count: 1,
    updated_at: '2026-12-22T12:02:00Z',
    alternate_examples: [],
  }
  let submitted: Record<string, unknown> | null = null
  request.mockImplementation(async (url, init) => {
    if (url === '/api/practice/mistakes?limit=10') return Response.json({ items: [grammarMistake], total: 1 })
    if (url === '/api/practice/attempts') {
      submitted = JSON.parse(String(init?.body))
      return Response.json({ recorded: true, already_recorded: false, target_id: 42, skill: 'word_order', mistake_state: 'resolved' })
    }
    return Response.json({})
  })

  render(<MemoryRouter><MistakesPage /></MemoryRouter>)
  await screen.findByText('Vanavond')
  const bank = within(screen.getByRole('group', { name: 'Available words' }))
  for (const token of ['eten', 'we', 'thuis']) {
    fireEvent.click(bank.getByRole('button', { name: token }))
  }
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))
  await screen.findByText('Resolved')
  expect(submitted).toMatchObject({
    target_kind: 'grammar',
    target_key: 'grammar:nl.v2.time_fronting',
    skill: 'word_order',
    exercise_type: 'token_order',
    prompt_hash: 'v2-time-2',
    correct: true,
  })
  expect(submitted).not.toHaveProperty('word_id')
})
