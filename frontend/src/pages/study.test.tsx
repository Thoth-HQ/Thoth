import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { audioPlayer } from '../audio/player'
import { WordDetail } from '../components/WordDetail'
import { getHomeCached, invalidateStudyCache, peekLearnSession, peekReviewSession, prefetchLearnSession, setCacheUser, syncHomePacks } from '../session/cache'
import { loadLearnCheckpoint } from '../session/learnCheckpoint'
import { setIDBFactoryForTest } from '../session/packStore'
import { setPreferencesUser, updatePreferences } from '../session/preferences'
import type { Word } from '../types/api'
import { LearnPage } from './LearnPage'
import { ReviewPage } from './ReviewPage'

const word: Word = {
  id: 1, lemma: 'wagen', syllables: 'wa·gen', variants: [], article: 'de', plural: 'wagens',
  ipa: '/ʋaːɣə(n)/', pos: 'noun', poses: ['noun', 'verb'], is_reflexive: false,
  conjugations: { auxiliary: 'hebben', is_separable: false, present_sg: 'waagt',
    past_sg: 'waagde', past_pl: 'waagden', past_participle: 'gewaagd' },
  senses: [{ pos: 'noun', en: 'vehicle', nl: 'een voertuig' }, { pos: 'verb', en: 'to dare', nl: 'durven' }],
  examples: [
    { id: 1, nl: 'Ik bel de garage op.', target_forms: ['bel', 'op'], en: 'I call the garage.', audio_url: '/call.mp3' },
    { id: 2, nl: 'Wij wagen een poging.', target_forms: ['wagen'], en: 'We give it a try.', audio_url: null },
  ],
  collocations: [{ phrase: 'een poging wagen', en: 'give it a try' }],
  derivatives: [{ word: 'waagstuk', pos: 'noun', en: 'venture' }],
  morphology: { parts: [{ piece: 'wag', type: 'stem', meaning: 'dare' }], summary: 'verb stem' },
  synonyms: [{ word: 'auto', pos: 'noun', en: 'car', nuance: 'more specific' }],
  audio_word_url: '/wagen.mp3', status: 'new', is_favorite: false, due_at: null, reps: 0, lapses: 0,
}
const choices = ['vehicle', 'door', 'house', 'boat'].map((en, i) => ({ word_id: i + 1, en, pos: 'noun' }))
const learn = { deck_id: 7, session_version: 3, deck: { id: 7 }, hide_article_before_answer: true, items: [{ word, choices }] }
const intervals = { good: { label: '8d' }, hard: { label: '3d' }, again: { label: '1d' } }
const request = vi.fn<typeof fetch>()
const audio = vi.fn<typeof fetch>()
function reply(body: unknown, status = 200) {
  request.mockResolvedValueOnce(Response.json(body, { status }))
}
function click(label: string) {
  fireEvent.click(screen.getByText(label))
}
function key(key: string) {
  fireEvent.keyDown(window, { key })
}
function body(index: number) {
  return JSON.parse(String(request.mock.calls[index][1]?.body))
}
function operationKey(index: number) {
  const value = new Headers(request.mock.calls[index][1]?.headers).get('Idempotency-Key')
  expect(value).toBeTruthy()
  return value
}

beforeEach(() => {
  setCacheUser(null)
  setCacheUser(1)
  request.mockReset()
  audio.mockReset().mockImplementation(async () => new Response())
  vi.stubGlobal('fetch', (url: string, options?: RequestInit) =>
    url.startsWith('/api/') ? request(url, options) : audio(url))
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  setPreferencesUser(null)
  setPreferencesUser(1)
  vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => {})
  vi.spyOn(audioPlayer, 'play').mockResolvedValue()
})
afterEach(() => {
  cleanup()
  setIDBFactoryForTest(undefined)
  setPreferencesUser(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('renders a prefetched Learn word synchronously with a single session request', async () => {
  reply(learn)
  prefetchLearnSession()
  await waitFor(() => expect(peekLearnSession()).toBeDefined())
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  expect(screen.getByRole('heading', { name: 'wagen' })).toBeVisible()
  expect(screen.queryByText('wa·gen')).toBeNull()
  expect(screen.queryByText('Loading')).toBeNull()
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0][0]).toBe('/api/learn/session')
  await waitFor(() => expect(audio.mock.calls).toEqual([['/wagen.mp3'], ['/call.mp3']]))
})

it('honors syllable breaks, article color, and auto-play user preferences', async () => {
  updatePreferences({ autoPlay: 'off', articleColors: false, syllableBreaks: false })
  reply({ ...learn, hide_article_before_answer: false })
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'wagen' })
  expect(screen.queryByText('wa·gen')).toBeNull()
  expect(screen.getByText('de')).toHaveClass('text-[var(--ink-muted)]')
  expect(audioPlayer.play).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText('Play wagen'))
  expect(audioPlayer.play).toHaveBeenCalledWith('/wagen.mp3', { text: 'wagen' })
  click('Show answer')
  expect(screen.getByRole('heading', { name: 'wagen' })).toBeVisible()
  expect(screen.queryByText('wa·gen')).toBeNull()
})

it('shows inline Delft-blue de pill beside headword when article hiding is off', async () => {
  reply({ ...learn, hide_article_before_answer: false })
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  const headword = await screen.findByRole('heading', { name: 'wagen' })
  const pill = screen.getByText('de')
  expect(pill).toHaveClass('text-[var(--accent-noun)]')
  expect(headword.compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it.each(['learn', 'review'])('warms the current and next two %s words and examples as the queue moves', async mode => {
  const items = ['wagen', 'eten', 'huis', 'boot'].map((lemma, i) => ({
    word: { ...word, id: i + 1, lemma, syllables: i === 0 ? 'wa·gen' : null, audio_word_url: '/' + lemma + '.mp3' }, choices, intervals,
  }))
  reply({ deck: learn.deck, items })
  if (mode === 'review') reply({})
  render(<MemoryRouter>{mode === 'learn' ? <LearnPage userId={1} /> : <ReviewPage />}</MemoryRouter>)
  await screen.findByRole('heading', { name: 'wagen' })
  await waitFor(() => expect(audio.mock.calls.map(([url]) => url)).toEqual([
    '/wagen.mp3', '/call.mp3', '/eten.mp3', '/huis.mp3',
  ]))
  click('Show answer')
  click(mode === 'learn' ? 'Next' : 'Good')
  await screen.findByText('eten')
  await waitFor(() => expect(audio).toHaveBeenLastCalledWith('/boot.mp3'))
})

it('keeps noun and verb grammar together above all four detail tabs', () => {
  render(<WordDetail word={word} onLookup={vi.fn()} />)
  const grammar = within(screen.getByText('pl. wagens').closest('section')!)
  for (const text of ['de', 'pl. wagens', 'hebben', 'waagt', 'waagde', 'waagden', 'gewaagd']) {
    expect(grammar.getByText(text)).toBeVisible()
  }
  expect(screen.getByText('durven')).toBeVisible()
  const panel = screen.getByRole('tabpanel')
  expect(panel.compareDocumentPosition(screen.getByRole('tablist')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  for (const [tab, text] of [['Collocations', 'een poging wagen'], ['Derivatives', 'waagstuk'], ['Roots', 'verb stem'], ['Synonyms', 'more specific']]) {
    click(tab)
    expect(panel).toHaveTextContent(text)
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent(tab)
  }
})

it.each([false, true])('graduates with the correct error flag after a hint and optional correction (%s)', async mistake => {
  reply(learn)
  reply({}, 503)
  reply({})
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'wagen' })
  expect(screen.queryByText('de')).toBeNull()
  expect(screen.queryByText('een voertuig')).toBeNull()
  for (const { en } of choices) expect(screen.getByText(en).closest('button')?.textContent).toBe('noun' + en)
  key('1')
  click('Next')
  expect(screen.getByLabelText('Mastery 1 of 3')).toBeVisible()
  expect(screen.queryByText('vehicle')).toBeNull()
  click('Hint')
  expect(screen.getByText('vehicle')).toBeVisible()
  expect(audioPlayer.play).toHaveBeenLastCalledWith('/wagen.mp3', { text: 'wagen' })
  click('Know')
  if (mistake) {
    click('Forgot')
    expect(screen.getByLabelText('Mastery 1 of 3')).toBeVisible()
    expect(screen.getByText('poging')).toBeVisible()
    click('Know')
  }
  click('Next')
  click('Know')
  expect(screen.getByLabelText('Mastery 3 of 3')).toBeVisible()
  expect(screen.getByLabelText('Undo')).toBeEnabled()
  click('Next')
  click('Next')
  await screen.findByRole('alert')
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[1][0]).toBe('/api/learn/graduate')
  expect(body(1)).toMatchObject({ word_id: 1, had_errors: mistake, deck_id: 7, session_version: 3 })
  click('Next')
  await screen.findByText('All new words done for today')
  expect(peekLearnSession()).toBeUndefined()
  expect(body(2)).toEqual(body(1))
  expect(operationKey(2)).toBe(operationKey(1))
  expect(screen.queryByLabelText('Undo')).toBeNull()
})

it('resumes one and two dots after reload and clears the checkpoint on graduation', async () => {
  function open() {
    reply(learn)
    return render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  }
  let page = open()
  await screen.findByRole('heading', { name: 'wagen' })
  for (const stage of [1, 2]) {
    click(stage === 1 ? 'vehicle' : 'Know')
    click('Next')
    page.unmount()
    invalidateStudyCache()
    page = open()
    expect(await screen.findByLabelText(`Mastery ${stage} of 3`)).toBeVisible()
    expect(screen.getByLabelText('Undo')).toBeDisabled()
    expect(screen.getByText(stage === 1 ? 'garage' : 'poging')).toBeVisible()
  }
  reply({})
  click('Know')
  click('Next')
  await screen.findByText('All new words done for today')
  await waitFor(() => expect(localStorage.getItem('thoth.learn.checkpoint.v1')).toBeNull())
})

it.each(['graduate', 'Mark as known', 'Favorite'])('discards the stale checkpoint on a %s conflict', async action => {
  const other = { word: { ...word, id: 2, lemma: 'deur', syllables: null }, choices }
  reply({ ...learn, items: [...learn.items, other] })
  reply({}, 409)
  reply({ ...learn, items: [other] })
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'wagen' })
  for (const answer of ['vehicle', 'door', 'Know', "Don't know"]) {
    click(answer)
    click('Next')
  }
  if (action === 'graduate') {
    click('Know')
    click('Next')
    expect(body(1)).toMatchObject({ word_id: 1, had_errors: false })
  } else {
    fireEvent.click(screen.getByLabelText(action))
    expect(request.mock.calls[1][0]).toBe('/api/words/1/flags')
  }
  await screen.findByText('Queue synced')
  expect(request.mock.calls[2][0]).toBe('/api/learn/session')
  expect(screen.getByText('deur')).toBeVisible()
  expect(screen.getByLabelText('Mastery 0 of 3')).toBeVisible()
  expect(screen.getByLabelText('Undo')).toBeDisabled()
  await waitFor(() => expect(loadLearnCheckpoint(1, learn.deck.id, 3)?.queue).toEqual([
    { wordId: 2, stage: 0, sessionErrors: 0, lastExampleIndex: -1 },
  ]))
})

it('does not transfer green dots to an overlapping word in a different deck', async () => {
  reply(learn)
  reply({}, 409)
  reply({ ...learn, deck_id: 8, session_version: 4, deck: { id: 8 } })
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'wagen' })
  click('vehicle')
  click('Next')
  fireEvent.click(screen.getByLabelText('Mark as known'))
  await screen.findByText('Queue synced')
  expect(screen.getByLabelText('Mastery 0 of 3')).toBeVisible()
  await waitFor(() => {
    expect(loadLearnCheckpoint(1, learn.deck.id, 3)).toBeNull()
    expect(loadLearnCheckpoint(1, 8, 4)?.queue[0].stage).toBe(0)
  })
})

it('clears local undo after graduation with another word still in the queue', async () => {
  reply({ ...learn, items: [...learn.items, { word: { ...word, id: 2, lemma: 'deur', syllables: null }, choices }] })
  reply({})
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'wagen' })
  for (let stage = 0; stage < 3; stage++) {
    click(stage ? 'Know' : 'vehicle')
    click('Next')
    if (stage < 2) {
      click('Show answer')
      click('Next')
    }
  }
  await screen.findByText('1/2')
  expect(screen.getByLabelText('Undo')).toBeDisabled()
  expect(screen.getByText('deur')).toBeVisible()
})

it('looks up split words, displays multiple parts of speech and handles missing audio', async () => {
  reply({ items: [{ word, intervals, schedule_version: 4 }] })
  reply({ lemma: 'bellen', query: 'bel', in_words: true, senses: [{ pos: 'verb', nl: 'telefoneren', en: 'call' }],
    entries: [{ pos: 'verb', senses: ['to ring'] }, { pos: 'noun', senses: ['bells'] }] })
  reply({ available: false })
  render(<MemoryRouter><ReviewPage /></MemoryRouter>)
  expect(await screen.findByText('bel')).toHaveClass('font-bold')
  expect(screen.getByText('op')).toHaveClass('font-bold')
  click('bel')
  const dialog = within(await screen.findByRole('dialog'))
  await dialog.findByText('bellen')
  expect(request.mock.calls[1][0]).toBe('/api/lookup?word=bel')
  for (const text of ['telefoneren', 'to ring', 'bells']) expect(dialog.getByText(text)).toBeVisible()
  key(' ')
  expect(screen.getByText('Show answer')).toBeVisible()
  fireEvent.click(dialog.getByLabelText('Play bellen'))
  expect(audioPlayer.unlock).toHaveBeenCalledOnce()
  expect(vi.mocked(audioPlayer.unlock).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(audioPlayer.play).mock.invocationCallOrder.at(-1)!)
  expect(audioPlayer.play).toHaveBeenLastCalledWith(null, { text: 'bellen' })
  key('Escape')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('uses the deck filter, retries failed ratings and repeats forgotten words before completing', async () => {
  reply({ items: [{ word, intervals, schedule_version: 4 }] })
  request.mockRejectedValueOnce(new TypeError())
  reply({ schedule_version: 5, intervals: { ...intervals, good: { label: '5d' } } })
  reply({ already_reviewed: false, schedule_version: 6 })
  reply({})
  render(<MemoryRouter initialEntries={['/review?deck_id=7']}><ReviewPage /></MemoryRouter>)
  await screen.findByText('Show answer')
  expect(request.mock.calls[0][0]).toBe('/api/review/session?deck_id=7')
  key(' ')
  for (const { label } of Object.values(intervals)) expect(screen.getByText(label)).toBeVisible()
  click('Again')
  await screen.findByRole('alert')
  key('3')
  await screen.findByText('Will repeat shortly')
  expect(peekReviewSession(7)).toBeUndefined()
  expect(screen.getByText('0/1')).toBeVisible()
  expect(body(2)).toMatchObject({ word_id: 1, rating: 'again', schedule_version: 4 })
  expect(operationKey(2)).toBe(operationKey(1))
  click('Show answer')
  expect(screen.getByText('5d')).toBeVisible()
  expect(screen.queryByText('8d')).toBeNull()
  click('Again')
  await screen.findByText('Show answer')
  expect(operationKey(3)).not.toBe(operationKey(2))
  click('Show answer')
  expect(screen.getByText('5d')).toBeVisible()
  click('Good')
  await screen.findByText('All due reviews done for today')
  expect(body(3).schedule_version).toBe(5)
  expect(body(4)).toMatchObject({ word_id: 1, rating: 'good', schedule_version: 6 })
})

it('persists favorites across local undo and commits mastered words', async () => {
  reply(learn)
  reply({ is_favorite: true })
  reply({})
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByText('Show answer')
  click('Show answer')
  click('Next')
  fireEvent.click(screen.getByLabelText('Favorite'))
  await waitFor(() => expect(screen.getByLabelText('Favorite')).toHaveAttribute('aria-pressed', 'true'))
  expect(peekLearnSession()).toBeUndefined()
  fireEvent.click(screen.getByLabelText('Undo'))
  expect(screen.getByLabelText('Favorite')).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByLabelText('Mark as known'))
  await screen.findByText('All new words done for today')
  expect(body(1)).toEqual({ is_favorite: true })
  expect(body(2)).toEqual({ mastered: true })
})

it('retries lookup, follows alternatives and distinguishes missing forms', async () => {
  reply({ items: [{ word, intervals, schedule_version: 4 }] })
  reply({}, 503)
  reply({ lemma: 'bel', alternatives: ['bellen'], audio_url: '/bel.mp3' })
  reply({}, 404)
  render(<MemoryRouter><ReviewPage /></MemoryRouter>)
  const trigger = await screen.findByText('bel')
  trigger.focus()
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByText('Retry'))
  fireEvent.click(await screen.findByLabelText('Play bel'))
  expect(audioPlayer.play).toHaveBeenLastCalledWith('/bel.mp3', { text: 'bel' })
  click('bellen')
  await screen.findByText('Word not found')
  expect(request.mock.calls[3][0]).toBe('/api/lookup?word=bellen')
  fireEvent.click(screen.getByRole('dialog'))
  expect(trigger).toHaveFocus()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('places a forgotten word after three other cards in a short queue', async () => {
  const items = ['wagen', 'eten', 'huis', 'boot'].map((lemma, i) => ({
    word: { ...word, id: i + 1, lemma, syllables: null }, intervals,
  }))
  reply({ items })
  for (const item of items) reply({ word_id: item.word.id })
  render(<MemoryRouter><ReviewPage /></MemoryRouter>)
  for (const [i, item] of items.entries()) {
    await screen.findByRole('heading', { name: item.word.lemma })
    click('Show answer')
    click(i ? 'Hard' : 'Again')
  }
  await screen.findByRole('heading', { name: 'wagen' })
  expect(screen.getByText('3/4')).toBeVisible()
  expect(body(4)).toMatchObject({ word_id: 4, rating: 'hard' })
})

it.each([true, false])('resyncs a conflicting graduation without clearing the screen (empty: %s)', async empty => {
  reply(learn)
  reply({ error: 'Conflict' }, 409)
  let resolve!: (response: Response) => void
  request.mockReturnValueOnce(new Promise<Response>(done => { resolve = done }))
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'wagen' })
  for (const answer of ['vehicle', 'Know', 'Know']) {
    click(answer)
    click('Next')
  }
  await screen.findByText('Queue updated, syncing')
  expect(screen.getByText('Next')).toBeDisabled()
  expect(screen.queryByText('Loading')).toBeNull()
  expect(request.mock.calls[2][0]).toBe('/api/learn/session')
  const items = empty ? [] : [{ word: { ...word, id: 2, lemma: 'deur', syllables: null }, choices }]
  resolve(Response.json({ ...learn, items }))
  await screen.findByText(empty ? 'All new words done for today' : 'deur')
  expect(screen.getByRole('status')).toHaveTextContent('Queue synced')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(request).toHaveBeenCalledTimes(3)
})

it('refreshes the queue on stale schedule and keeps the notice for already reviewed cards', async () => {
  reply({ items: [{ word, intervals, schedule_version: 4 }, { word: { ...word, id: 2, lemma: 'deur', syllables: null, examples: [] }, intervals }] })
  reply({ error: 'Conflict' }, 409)
  reply({ items: [{ word: { ...word, id: 2, lemma: 'deur', syllables: null }, intervals, schedule_version: 9 }] })
  reply({ already_reviewed: true })
  render(<MemoryRouter><ReviewPage /></MemoryRouter>)
  for (const next of ['deur', 'All due reviews done for today']) {
    fireEvent.click(await screen.findByText('Show answer'))
    click('Again')
    await screen.findByText(next)
    expect(screen.getByRole('status')).toHaveTextContent('Updated on another device')
    expect(screen.queryByRole('alert')).toBeNull()
  }
  expect(request.mock.calls[2][0]).toBe('/api/review/session')
  expect(body(3).schedule_version).toBe(9)
  expect(operationKey(3)).not.toBe(operationKey(1))
})

it('links to Decks when the requested review deck does not exist', async () => {
  reply({}, 404)
  render(<MemoryRouter initialEntries={['/review?deck_id=999']}><ReviewPage /></MemoryRouter>)
  await screen.findByText('Deck not found')
  expect(screen.getByRole('link', { name: 'Back to Decks' })).toHaveAttribute('href', '/library?view=decks')
  expect(screen.queryByText('Retry')).toBeNull()
})

it.each(['blocked', 'error'] as const)('scopes %s playback messages to the matching example', status => {
  vi.spyOn(audioPlayer, 'getState').mockReturnValue({ status, currentUrl: '/call.mp3' })
  render(<WordDetail word={word} onLookup={vi.fn()} />)
  const message = screen.getByRole('status')
  expect(message).toHaveTextContent(status === 'blocked' ? 'Tap to play audio' : 'Audio unavailable')
  expect(screen.getAllByLabelText('Play example')[0].parentElement).toContainElement(message)
})

it('keeps expansion tabs usable when enrichment fields are null', () => {
  render(<WordDetail word={{ ...word, collocations: null, derivatives: null, morphology: null, synonyms: null }} onLookup={vi.fn()} />)
  for (const tab of screen.getAllByRole('tab')) {
    fireEvent.click(tab)
    expect(screen.getByRole('tabpanel')).toHaveTextContent('No entries')
  }
})

it('opens AddToDeckSheet from WordDetail, blocks shortcuts while open, and adds to custom decks', async () => {
  reply({ ...learn, hide_article_before_answer: false })
  reply({ decks: [{ id: 1, name: 'General', is_public: true, total_words: 10 }, { id: 9, name: 'Exam B1', is_public: false, total_words: 4 }] })
  reply({ deck_id: 9, word_id: 1, content_version: 2 })
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByText('Show answer')
  click('Show answer')
  fireEvent.click(screen.getByRole('button', { name: 'Add to deck' }))
  const dialog = within(await screen.findByRole('dialog'))
  await dialog.findByText('Exam B1')
  expect(dialog.queryByText('General')).toBeNull()
  key('r')
  expect(audioPlayer.play).toHaveBeenCalledTimes(2)
  fireEvent.click(dialog.getByText('Exam B1'))
  expect(await dialog.findByRole('status')).toHaveTextContent('Added')
  expect(request).toHaveBeenLastCalledWith('/api/decks/9/words', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ word_id: 1, section: '' }),
  }))
  key('Escape')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('renders warm local Learn synchronously from IndexedDB pack without requesting /api/learn/session', async () => {
  const store = { get: () => ({ result: undefined }), getAll: () => ({ result: [] }), index: () => store, put: () => {} }
  const db = {
    close() {},
    transaction() {
      const tx = { objectStore: () => store, oncomplete: () => {} }
      queueMicrotask(() => tx.oncomplete())
      return tx
    },
  }
  setCacheUser(null)
  setIDBFactoryForTest({
    open() {
      const req = { result: db, onsuccess: () => {} }
      queueMicrotask(() => req.onsuccess())
      return req
    },
  } as unknown as IDBFactory)
  setCacheUser(1)
  const deck = { id: 7, slug: 'dutch-core', name: 'Core', is_public: true, content_version: 1, daily_new_limit: 20, hide_article_before_answer: false }
  const packWords = [
    word,
    ...[2, 3, 4].map(id => ({ ...word, id, lemma: 'woord' + id, syllables: null, senses: [{ pos: 'noun', en: 'sense' + id, nl: 'uitleg' + id }] })),
  ]
  request.mockImplementation(async url => {
    switch (url) {
      case '/api/home': return Response.json({ active_deck: deck, today_learned: 0, learn_remaining: 4 })
      case '/api/packs/manifest': return Response.json({ packs: [{ deck_id: 7, is_public: true, pack_url: '/packs/dutch-core.v1.json' }] })
      case '/api/sync/pull?since_seq=0&limit=500': return Response.json({ items: [], next_seq: 1, has_more: false })
      case '/api/sync/pull?since_seq=1&limit=500': return Response.json({ items: [], next_seq: 1, has_more: false })
      default: return Response.json({})
    }
  })
  audio.mockImplementation(async url => url === '/packs/dutch-core.v1.json'
    ? Response.json({ schema_version: 1, deck_id: 7, slug: 'dutch-core', content_version: 1, word_ids: packWords.map(w => w.id), sections: {}, words: packWords })
    : new Response())
  const summary = await getHomeCached()
  await syncHomePacks(summary)
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  expect(screen.getByRole('heading', { name: 'wagen' })).toBeVisible()
  expect(screen.queryByText('wa·gen')).toBeNull()
  expect(screen.queryByText('Loading')).toBeNull()
  await waitFor(() => expect(audio).toHaveBeenCalledWith('/wagen.mp3'))
  expect(request.mock.calls.map(([url]) => url)).not.toContain('/api/learn/session')
})

it('bookmarks example sentences and saves or clears personal word notes in WordDetail without firing study shortcuts', async () => {
  const detailWord: Word = {
    ...word,
    id: 77,
    examples: [{ id: 9, nl: 'Wij varen morgen weg.', target_forms: ['varen'], en: 'We sail tomorrow.', audio_url: null }],
  }
  reply({ id: 55, word_id: 77, nl: 'Wij varen morgen weg.', en: 'We sail tomorrow.', audio_url: null, source_type: 'word_example', created_at: '' }, 201)
  reply({ deleted: true })
  reply({ word_id: 77, note: 'irregular past voer', updated_at: '2026-12-16T10:00:00Z' })
  reply({ word_id: 77, note: '', updated_at: null })

  const Wrapper = () => {
    return <WordDetail word={detailWord} onLookup={vi.fn()} />
  }
  render(<Wrapper />)

  fireEvent.click(screen.getByRole('button', { name: 'Save sentence' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove saved sentence' })).toHaveAttribute('aria-pressed', 'true'))
  expect(body(0)).toEqual({
    word_id: 77,
    nl: 'Wij varen morgen weg.',
    en: 'We sail tomorrow.',
    source_type: 'word_example',
    target_forms: ['varen'],
  })

  fireEvent.click(screen.getByRole('button', { name: 'Remove saved sentence' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save sentence' })).toHaveAttribute('aria-pressed', 'false'))
  expect(request.mock.calls[1][0]).toBe('/api/sentences/55')

  fireEvent.click(screen.getByRole('button', { name: 'Add note' }))
  const textarea = screen.getByLabelText('Word note')
  fireEvent.keyDown(textarea, { key: 'r' })
  expect(audioPlayer.play).not.toHaveBeenCalled()
  fireEvent.change(textarea, { target: { value: 'irregular past voer' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await screen.findByText('irregular past voer')
  expect(request.mock.calls[2][0]).toBe('/api/words/77/note')
  expect(body(2)).toEqual({ note: 'irregular past voer' })

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
  await waitFor(() => expect(screen.queryByText('irregular past voer')).toBeNull())
  expect(screen.getByRole('button', { name: 'Add note' })).toBeVisible()
})

it('honors an explicit review limit before the batch preference', async () => {
  updatePreferences({ reviewBatchSize: 20 })
  reply({ items: [{ word, intervals, schedule_version: 4 }] })
  reply({ already_reviewed: false, schedule_version: 6 })
  reply({ items: [{ word, intervals, schedule_version: 4 }] })
  reply({ already_reviewed: false, schedule_version: 6 })

  const { unmount } = render(<MemoryRouter initialEntries={['/review?limit=10']}><ReviewPage /></MemoryRouter>)
  await screen.findByText('Show answer')
  expect(request.mock.calls[0][0]).toBe('/api/review/session?limit=10')
  key(' ')
  click('Good')
  await screen.findByText('All due reviews done for today')
  expect(body(1)).toMatchObject({ word_id: 1, rating: 'good' })
  unmount()

  render(<MemoryRouter initialEntries={['/review']}><ReviewPage /></MemoryRouter>)
  await screen.findByText('Show answer')
  expect(request.mock.calls[2][0]).toBe('/api/review/session?limit=20')
})

it('cycles ReviewPage front examples lazily into corpus sentences without revealing English early', async () => {
  reply({ items: [{ word, intervals, schedule_version: 4 }] })
  reply({
    word_id: 1,
    lemma: 'wagen',
    has_more: false,
    items: [
      {
        id: 301,
        nl: 'Ze wagen een sprong vooruit.',
        en: 'They dare a leap forward.',
        register: 'neutral',
        word_count: 5,
        highlights: ['wagen'],
      },
    ],
  })

  render(<MemoryRouter initialEntries={['/review']}><ReviewPage /></MemoryRouter>)
  await screen.findByText('Show answer')
  expect(screen.getByText('bel')).toBeVisible()
  expect(request).toHaveBeenCalledOnce()

  click('New example')
  expect(screen.getByText('poging')).toBeVisible()
  expect(screen.queryByText('We give it a try.')).toBeNull()
  expect(request).toHaveBeenCalledOnce()

  click('New example')
  await screen.findByText('sprong')
  expect(request.mock.calls[1][0]).toBe('/api/words/1/examples?limit=6')
  expect(screen.getByText('wagen', { selector: 'button.font-bold' })).toBeVisible()
  expect(screen.queryByText('They dare a leap forward.')).toBeNull()

  click('New example')
  expect(screen.getByText('bel')).toBeVisible()
  expect(request).toHaveBeenCalledTimes(2)
})

it('hides syllable breaks on prompt cards and shows them only inside WordDetail', async () => {
  reply(learn)
  const { unmount } = render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'wagen' })
  expect(screen.queryByText('wa·gen')).toBeNull()

  click('vehicle')
  expect(screen.getByRole('heading', { name: 'wa·gen' })).toBeVisible()

  click('Next')
  expect(screen.getByRole('heading', { name: 'wagen' })).toBeVisible()
  expect(screen.queryByText('wa·gen')).toBeNull()

  click('Know')
  expect(screen.getByRole('heading', { name: 'wa·gen' })).toBeVisible()

  click('Next')
  expect(screen.getByRole('heading', { name: 'wagen' })).toBeVisible()
  expect(screen.queryByText('wa·gen')).toBeNull()

  click("Don't know")
  expect(screen.getByRole('heading', { name: 'wa·gen' })).toBeVisible()
  unmount()

  reply({ items: [{ word, intervals, schedule_version: 4 }] })
  render(<MemoryRouter><ReviewPage /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'wagen' })
  expect(screen.queryByText('wa·gen')).toBeNull()

  click('Show answer')
  expect(screen.getByRole('heading', { name: 'wa·gen' })).toBeVisible()
})

it('loops cleanly between a single static example and corpus examples', async () => {
  const singleExampleWord = { ...word, examples: [word.examples[0]] }
  reply({ items: [{ word: singleExampleWord, intervals }] })
  reply({
    word_id: 1,
    lemma: 'wagen',
    has_more: false,
    items: [
      { id: 301, nl: 'Ze wagen een sprong vooruit.', en: 'They dare a leap forward.', register: 'neutral', word_count: 5, highlights: ['wagen'] },
      { id: 302, nl: 'We wagen nog een kans.', en: 'We take another chance.', register: 'spoken', word_count: 5, highlights: ['wagen'] },
    ],
  })
  reply({ word_id: 1, status: 'learned', due_at: '2026-12-19T12:00:00Z', reps: 2, lapses: 1, sync_seq: 11 })

  render(<MemoryRouter initialEntries={['/review']}><ReviewPage userId={1} /></MemoryRouter>)
  await screen.findByText('Show answer')
  expect(screen.getByText('bel')).toBeVisible()

  click('New example')
  await screen.findByText('sprong')
  click('New example')
  expect(screen.getByText('kans')).toBeVisible()
  click('New example')
  expect(screen.getByText('bel')).toBeVisible()
  click('New example')
  expect(screen.getByText('sprong')).toBeVisible()

  click('Show answer')
  click('Again')
  await waitFor(() => expect(request.mock.calls.some(([url]) => url === '/api/review/submit')).toBe(true))
})

it.each([3, 2])('offers %i distinct choices when the server exhausts the pool', async count => {
  reply({ ...learn, items: [{ word, choices: choices.slice(0, count) }] })
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByText('Show answer')
  expect(screen.getAllByRole('button', { name: /noun/ })).toHaveLength(count)
  click('vehicle')
  click('Next')
  expect(screen.getByLabelText('Mastery 1 of 3')).toBeVisible()
})

it.each([1, 0])('requires reveal and self-assessment with %i choices', async count => {
  reply({ ...learn, items: [{ word, choices: choices.slice(0, count) }] })
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByText('Show answer')
  expect(screen.queryByText('vehicle')).toBeNull()
  key('1')
  click('Show answer')
  expect(screen.getByLabelText('Mastery 0 of 3')).toBeVisible()
  expect(screen.getByText('vehicle')).toBeVisible()
  key('Enter')
  click("Don't know")
  expect(screen.getByLabelText('Mastery 0 of 3')).toBeVisible()
  click('Show answer')
  click('Know')
  expect(screen.getByLabelText('Mastery 1 of 3')).toBeVisible()
  expect(request).toHaveBeenCalledOnce()
})
