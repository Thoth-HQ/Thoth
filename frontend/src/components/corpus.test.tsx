import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { audioPlayer } from '../audio/player'
import { setExtrasUser } from '../session/extrasStore'
import { setPreferencesUser } from '../session/preferences'
import type { Word } from '../types/api'
import { LookupSheet } from './LookupSheet'
import { WordDetail } from './WordDetail'

const word: Word = {
  id: 1,
  lemma: 'opbellen',
  syllables: 'op·bel·len',
  variants: [],
  article: null,
  plural: null,
  ipa: '/ˈɔpbɛlə(n)/',
  pos: 'verb',
  poses: ['verb'],
  is_reflexive: false,
  conjugations: {
    auxiliary: 'hebben',
    is_separable: true,
    present_sg: 'belt op',
    past_sg: 'belde op',
    past_pl: 'belden op',
    past_participle: 'opgebeld',
  },
  senses: [{ pos: 'verb', en: 'to call up', nl: 'telefoneren' }],
  examples: [{ id: 10, nl: 'Ik bel je straks.', target_forms: ['bel'], en: 'I will call you soon.', audio_url: null }],
  collocations: null,
  derivatives: null,
  morphology: null,
  synonyms: null,
  audio_word_url: null,
  status: 'learned',
  is_favorite: false,
  due_at: null,
  reps: 1,
  lapses: 0,
}

const request = vi.fn<typeof fetch>()

function reply(body: unknown, status = 200) {
  request.mockResolvedValueOnce(Response.json(body, { status }))
}

beforeEach(() => {
  request.mockReset()
  vi.stubGlobal('fetch', request)
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  setExtrasUser(null)
  setExtrasUser(1)
  setPreferencesUser(null)
  setPreferencesUser(1)
  vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => {})
  vi.spyOn(audioPlayer, 'play').mockResolvedValue()
})

afterEach(() => {
  cleanup()
  setExtrasUser(null)
  setPreferencesUser(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('loads WordDetail corpus examples lazily, filters by register, paginates, looks up words, and bookmarks', async () => {
  const onLookup = vi.fn()
  reply({
    word_id: 1,
    lemma: 'opbellen',
    has_more: true,
    items: [
      { id: 101, nl: 'Ik bel je vanavond op.', en: 'I will call you tonight.', register: 'spoken', word_count: 5, highlights: ['bel', 'op'] },
      { id: 102, nl: 'Hij heeft meteen opgebeld.', en: 'He called right away.', register: 'neutral', word_count: 4, highlights: ['opgebeld'] },
    ],
  })
  reply({
    word_id: 1,
    lemma: 'opbellen',
    has_more: false,
    items: [
      { id: 103, nl: 'Ze belt hem morgen op.', en: 'She calls him tomorrow.', register: 'spoken', word_count: 5, highlights: ['belt', 'op'] },
    ],
  })
  reply({
    word_id: 1,
    lemma: 'opbellen',
    has_more: false,
    items: [
      { id: 104, nl: 'Kunt u ons kantoor opbellen?', en: 'Can you phone our office?', register: 'formal', word_count: 5, highlights: ['opbellen'] },
    ],
  })
  reply({
    id: 71,
    word_id: 1,
    nl: 'Kunt u ons kantoor opbellen?',
    en: 'Can you phone our office?',
    audio_url: null,
    source_type: 'corpus',
    created_at: '',
  }, 201)
  reply({ deleted: true })

  render(<WordDetail word={word} onLookup={onLookup} />)
  expect(request).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'More examples' }))
  await screen.findByText('I will call you tonight.')
  expect(request.mock.calls[0][0]).toBe('/api/words/1/examples?limit=6')
  const firstRow = screen.getByText('I will call you tonight.').closest('li')!
  expect(within(firstRow).getByText('bel')).toHaveClass('font-bold')
  expect(within(firstRow).getByText('op')).toHaveClass('font-bold')
  expect(screen.getByRole('button', { name: 'Spoken' })).toBeVisible()
  expect(screen.queryByText('neutral')).toBeNull()

  fireEvent.click(within(firstRow).getByText('vanavond'))
  expect(onLookup).toHaveBeenCalledWith('vanavond')

  fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
  await screen.findByText('She calls him tomorrow.')
  expect(request.mock.calls[1][0]).toBe('/api/words/1/examples?limit=6&offset=2')
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Formal' }))
  await screen.findByText('Can you phone our office?')
  expect(request.mock.calls[2][0]).toBe('/api/words/1/examples?register=formal&limit=6')

  const saveButtons = screen.getAllByRole('button', { name: 'Save sentence' })
  fireEvent.click(saveButtons[saveButtons.length - 1])
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove saved sentence' })).toHaveAttribute('aria-pressed', 'true'))
  expect(JSON.parse(String(request.mock.calls[3][1]?.body))).toEqual({
    word_id: 1,
    nl: 'Kunt u ons kantoor opbellen?',
    en: 'Can you phone our office?',
    source_type: 'corpus',
    target_forms: ['opbellen'],
  })

  fireEvent.click(screen.getByRole('button', { name: 'Remove saved sentence' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove saved sentence' })).toBeNull())
  expect(request.mock.calls[4][0]).toBe('/api/sentences/71')
})

it('loads corpus examples lazily in LookupSheet and supports word navigation', async () => {
  reply({
    query: 'bel',
    lemma: 'opbellen',
    in_words: true,
    word_id: 1,
    poses: ['verb'],
    senses: [{ pos: 'verb', nl: 'telefoneren', en: 'to call up' }],
    entries: [],
  })
  reply({
    query: 'opbellen',
    has_more: false,
    items: [
      { id: 201, nl: 'Bel de dokter op.', en: 'Call the doctor.', register: 'spoken', word_count: 4, highlights: ['Bel', 'op'] },
    ],
  })
  reply({
    query: 'dokter',
    lemma: 'dokter',
    in_words: false,
    poses: ['noun'],
    entries: [{ pos: 'noun', article: 'de', ipa: null, senses: ['doctor'] }],
  })

  render(<LookupSheet token="bel" onClose={vi.fn()} />)
  const dialog = within(await screen.findByRole('dialog'))
  await dialog.findByText('to call up')
  expect(request).toHaveBeenCalledOnce()

  fireEvent.click(dialog.getByRole('button', { name: 'Examples' }))
  await dialog.findByText('Call the doctor.')
  expect(request.mock.calls[1][0]).toBe('/api/corpus/search?q=opbellen&limit=4')

  fireEvent.click(dialog.getByText('dokter'))
  await dialog.findByText('doctor')
  expect(request.mock.calls[2][0]).toBe('/api/lookup?word=dokter')
})
