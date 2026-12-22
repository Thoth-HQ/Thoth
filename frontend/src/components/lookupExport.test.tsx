import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setToken } from '../api/client'
import { audioPlayer } from '../audio/player'
import { LibraryPage } from '../pages/LibraryPage'
import { MePage } from '../pages/MePage'
import { setCacheUser } from '../session/cache'
import { setExtrasUser } from '../session/extrasStore'
import { setPreferencesUser } from '../session/preferences'
import type { DeckSummary, User, Word } from '../types/api'
import { ExportSheet } from './ExportSheet'
import { LookupSheet } from './LookupSheet'

const user: User = { id: 1, email: 'learner@thoth.nl', display_name: 'Learner', role: 'user', created_at: '2026-01-01T00:00:00Z' }
const deck: DeckSummary = {
  id: 1, slug: 'dutch-general', name: 'General Dutch', is_public: true,
  daily_new_limit: 20, daily_review_limit: 100, hide_article_before_answer: false,
  description: '', total_words: 20, learned_words: 3, mastered_words: 2, is_active: true,
}
const customDeck: DeckSummary = {
  ...deck, id: 9, slug: 'user-1-exam', name: 'Exam Prep', is_public: false, source_type: 'user',
  total_words: 4, learned_words: 0, mastered_words: 0, is_active: false,
}
const word: Word = {
  id: 3, lemma: 'huis', syllables: null, variants: [], article: 'het', plural: 'huizen',
  ipa: '/ɦœy̯s/', pos: 'noun', poses: ['noun'], is_reflexive: false, conjugations: null,
  senses: [{ pos: 'noun', en: 'house', nl: 'woning' }],
  examples: [], collocations: null, derivatives: null, morphology: null, synonyms: null,
  audio_word_url: null, status: 'learned', is_favorite: true, due_at: null, reps: 2, lapses: 0,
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
    clear: () => storage.clear(),
  })
  setToken('tok')
  setCacheUser(null)
  setCacheUser(1)
  setExtrasUser(null)
  setExtrasUser(1)
  setPreferencesUser(null)
  setPreferencesUser(1)
  vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => {})
  vi.spyOn(audioPlayer, 'play').mockResolvedValue()
  vi.spyOn(audioPlayer, 'stop').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  setCacheUser(null)
  setExtrasUser(null)
  setPreferencesUser(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('hydrates LookupSheet favorite state, toggles favorite, stacks AddToDeckSheet on Escape, and hides actions outside curated words', async () => {
  const onClose = vi.fn()
  const onWordChanged = vi.fn()
  reply({
    query: 'huis', lemma: 'huis', in_words: true, word_id: 3, is_favorite: true,
    article: 'het', poses: ['noun'], senses: [{ pos: 'noun', en: 'house', nl: 'woning' }], entries: [],
  })
  reply({ word_id: 3, status: 'learned', is_favorite: false, sync_seq: 9 })
  reply({ decks: [deck, customDeck] })
  reply({ deck_id: 9, word_id: 3, content_version: 2 }, 201)

  render(
    <MemoryRouter>
      <LookupSheet token="huis" userId={1} onClose={onClose} onWordChanged={onWordChanged} />
    </MemoryRouter>,
  )

  const fav = await screen.findByRole('button', { name: 'Favorited' })
  expect(fav).toHaveAttribute('aria-pressed', 'true')

  fireEvent.click(fav)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Favorite' })).toHaveAttribute('aria-pressed', 'false'))
  expect(onWordChanged).toHaveBeenCalledOnce()
  expect(request.mock.calls[1][0]).toBe('/api/words/3/flags')

  fireEvent.click(screen.getByRole('button', { name: 'Add to deck' }))
  const deckHeading = await screen.findByRole('heading', { name: /Add huis to deck/i })
  const deckDialog = within(deckHeading.closest('[role="dialog"]')!)
  fireEvent.click(await deckDialog.findByRole('button', { name: /Exam Prep/ }))
  expect(await deckDialog.findByRole('status')).toHaveTextContent('Added')

  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('heading', { name: /Add huis to deck/i })).toBeNull())
  expect(onClose).not.toHaveBeenCalled()

  fireEvent.keyDown(window, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledOnce()

  cleanup()
  reply({
    query: 'bakker', lemma: 'bakker', in_words: false,
    entries: [{ pos: 'noun', article: 'de', ipa: null, senses: ['baker'] }],
  })
  render(<MemoryRouter><LookupSheet token="bakker" userId={1} onClose={vi.fn()} /></MemoryRouter>)
  await screen.findByText('baker')
  expect(screen.queryByRole('button', { name: /Favorite/ })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Add to deck' })).toBeNull()
})

it('handles ExportSheet scopes, formats, download, empty scope, errors, and Escape', async () => {
  const onClose = vi.fn()
  const createdUrls: string[] = []
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => {
      const url = 'blob:mock-' + (createdUrls.length + 1)
      createdUrls.push(url)
      return url
    }),
    revokeObjectURL: vi.fn(),
  })

  reply({
    exported_at: '2026-12-17T10:00:00Z',
    scope: 'notes',
    words: [],
    notes: [{ word_id: 3, lemma: 'huis', article: 'het', en: 'house', note: 'het huis', updated_at: '' }],
    sentences: [],
  })
  reply({ exported_at: '2026-12-17T10:00:00Z', scope: 'weak', words: [], notes: [], sentences: [] })
  reply({}, 500)

  render(<ExportSheet defaultScope="notes" onClose={onClose} />)
  expect(request).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Notes' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: 'Markdown' })).toHaveAttribute('aria-pressed', 'true')

  fireEvent.click(screen.getByRole('button', { name: 'Anki TSV' }))
  expect(screen.getByRole('button', { name: 'Anki TSV' })).toHaveAttribute('aria-pressed', 'true')

  fireEvent.click(screen.getByRole('button', { name: 'Download' }))
  expect(await screen.findByRole('status')).toHaveTextContent('Exported 1 item')
  expect(clickSpy).toHaveBeenCalledOnce()
  expect(request.mock.calls[0][0]).toBe('/api/export?scope=notes')

  fireEvent.click(screen.getByRole('button', { name: 'Weak' }))
  fireEvent.click(screen.getByRole('button', { name: 'Download' }))
  expect(await screen.findByRole('status')).toHaveTextContent('Nothing to export in this scope')
  expect(clickSpy).toHaveBeenCalledOnce()
  expect(request.mock.calls[1][0]).toBe('/api/export?scope=weak')

  fireEvent.click(screen.getByRole('button', { name: 'Download' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Export failed. Try again.')

  fireEvent.keyDown(window, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledOnce()
})

it('searches dictionary inflections lazily, opens LookupSheet from matches and word rows, and preselects ExportSheet scope in Library', async () => {
  reply({ items: [word], total: 1 })
  reply({
    query: 'liepen',
    items: [
      { lemma: 'lopen', in_words: true, word_id: 5, pos: 'verb', en: 'to walk', matched_form: 'liepen' },
      { lemma: 'liepen', in_words: false, pos: 'verb', en: 'inflection of lopen' },
    ],
  })
  reply({
    query: 'lopen', lemma: 'lopen', in_words: true, word_id: 5, is_favorite: false,
    poses: ['verb'], senses: [{ pos: 'verb', en: 'to walk', nl: 'gaan' }], entries: [],
  })
  reply({
    query: 'Liepen!', lemma: 'lopen', in_words: true, word_id: 5, is_favorite: false,
    poses: ['verb'], senses: [{ pos: 'verb', en: 'to walk', nl: 'gaan' }], entries: [],
  })
  reply({
    query: 'huis', lemma: 'huis', in_words: true, word_id: 3, is_favorite: true,
    article: 'het', poses: ['noun'], senses: [{ pos: 'noun', en: 'house', nl: 'woning' }], entries: [],
  })
  reply({ items: [], total: 0, page: 1, limit: 20 })

  render(
    <MemoryRouter initialEntries={['/library?tab=weak']}>
      <Routes>
        <Route path="/library" element={<LibraryPage userId={1} />} />
      </Routes>
    </MemoryRouter>,
  )

  await screen.findByText('house')
  expect(request).toHaveBeenCalledOnce()

  const input = screen.getByLabelText('Look up Dutch word')
  fireEvent.change(input, { target: { value: 'l' } })
  expect(request).toHaveBeenCalledOnce()

  fireEvent.change(input, { target: { value: 'liepen' } })
  const matches = await screen.findByRole('list', { name: 'Dictionary matches' })
  expect(within(matches).getByText('from liepen')).toBeVisible()
  expect(request.mock.calls[1][0]).toBe('/api/dictionary/search?q=liepen&limit=8')

  fireEvent.click(within(matches).getByText('lopen'))
  const dialog = within(await screen.findByRole('dialog'))
  await dialog.findByText('to walk')
  fireEvent.click(dialog.getByLabelText('Close'))

  fireEvent.change(input, { target: { value: '  Liepen!  ' } })
  fireEvent.click(screen.getByRole('button', { name: 'Look up' }))
  const directDialog = within(await screen.findByRole('dialog'))
  await directDialog.findByText('to walk')
  expect(request.mock.calls.some(([url]) => url === '/api/lookup?word=Liepen%21')).toBe(true)
  fireEvent.click(directDialog.getByLabelText('Close'))
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))

  fireEvent.click(screen.getByRole('button', { name: /^huis/ }))
  const wordDialog = within(await screen.findByRole('dialog'))
  await wordDialog.findByText('woning')
  fireEvent.click(wordDialog.getByLabelText('Close'))

  fireEvent.click(screen.getByRole('button', { name: 'Export data' }))
  const exportDialog = within(await screen.findByRole('dialog'))
  expect(exportDialog.getByRole('button', { name: 'Weak' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(exportDialog.getByLabelText('Close'))

  fireEvent.click(screen.getByRole('link', { name: 'Back to Library' }))
  fireEvent.click(screen.getByRole('link', { name: 'Notes' }))
  await screen.findByText('No word notes yet')
  fireEvent.click(screen.getByRole('button', { name: 'Export data' }))
  const notesExport = within(await screen.findByRole('dialog'))
  expect(notesExport.getByRole('button', { name: 'Notes' })).toHaveAttribute('aria-pressed', 'true')
})

it('closes both lookup dialogs when creating a deck from the Library hub', async () => {
  request.mockImplementation(async url => {
    if (String(url).startsWith('/api/dictionary/search')) return Response.json({ items: [] })
    if (url === '/api/decks') return Response.json({ decks: [deck] })
    return Response.json({
      query: 'huis', lemma: 'huis', in_words: true, word_id: 3, is_favorite: true,
      article: 'het', poses: ['noun'], senses: word.senses, entries: [],
    })
  })
  render(<MemoryRouter initialEntries={['/library']}><LibraryPage userId={1} /></MemoryRouter>)
  fireEvent.change(screen.getByLabelText('Look up Dutch word'), { target: { value: 'huis' } })
  fireEvent.click(screen.getByRole('button', { name: 'Look up' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Add to deck' }))
  fireEvent.click(await screen.findByRole('link', { name: 'Create in Library' }))
  await screen.findByRole('button', { name: 'New deck' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('opens ExportSheet preselected to All from Me without extra mount fetches', async () => {
  reply({
    checkins: [], streak_days: 0,
    totals: { learned: 0, mastered: 0, favorites: 0 },
    decks: [deck],
  })

  render(
    <MemoryRouter initialEntries={['/me']}>
      <Routes>
        <Route path="/me" element={<MePage user={user} onLogout={vi.fn()} />} />
      </Routes>
    </MemoryRouter>,
  )

  await screen.findByText(user.email)
  expect(request).toHaveBeenCalledOnce()

  fireEvent.click(screen.getByRole('button', { name: 'Export' }))
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
})

it('shows truncated notice when ExportSheet receives truncated response', async () => {
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:trunc-1'), revokeObjectURL: vi.fn() })
  reply({
    exported_at: '2026-12-17T10:00:00Z',
    scope: 'notes',
    truncated: true,
    words: [],
    notes: [{ word_id: 3, lemma: 'huis', article: 'het', en: 'house', note: 'het huis', updated_at: '' }],
    sentences: [],
  })

  render(<ExportSheet defaultScope="notes" onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Download' }))
  expect(await screen.findByRole('status')).toHaveTextContent('Exported first 1 item')
})
