import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from '../App'
import { audioPlayer } from '../audio/player'
import { getLearnSessionCached, getReviewSessionCached, setCacheUser } from '../session/cache'
import { getPreferences, setPreferencesUser } from '../session/preferences'

const user = { id: 1, email: 'learner@example.org', display_name: 'Eva', role: 'user', created_at: '' }
const deck = {
  id: 1, name: 'General Dutch', is_active: true, daily_new_limit: 20, daily_review_limit: 100,
  hide_article_before_answer: false, learned_words: 3, mastered_words: 2, total_words: 20,
}
const second = { ...deck, id: 2, name: 'Core Vocabulary', is_active: false }
const home = { learn_remaining: 12, review_due: 7, streak_days: 4, checked_in_today: false }
const word = { id: 3, lemma: 'huis', article: 'het', senses: [{ en: 'house' }], audio_word_url: '/audio/huis.mp3', is_favorite: false }
const request = vi.fn<typeof fetch>()

function reply(body: unknown, status = 200) {
  request.mockResolvedValueOnce(Response.json(body, { status }))
}

function Location() {
  const { pathname, search } = useLocation()
  return <span data-testid="location">{pathname + search}</span>
}

function open(path: string, authenticated = true) {
  if (authenticated) {
    localStorage.setItem('thoth.user', JSON.stringify(user))
    localStorage.setItem('thoth.token', 'session')
  }
  render(<MemoryRouter initialEntries={[path]}><App /><Location /></MemoryRouter>)
}

beforeEach(() => {
  setCacheUser(null)
  setPreferencesUser(null)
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
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  setPreferencesUser(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('protects private routes and preserves email after invalid credentials', async () => {
  reply({ allow_registration: false })
  reply({}, 401)
  open('/me', false)
  const email = await screen.findByLabelText('Email')
  fireEvent.change(email, { target: { value: user.email } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'incorrect' } })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect email or password')
  expect(email).toHaveValue(user.email)
  expect(screen.queryByText('Create an account')).toBeNull()
  expect(screen.getByTestId('location')).toHaveTextContent('/login')
})

it('offers registration only when allowed and persists the resulting session', async () => {
  reply({ allow_registration: true })
  reply({ token: 'session', user })
  reply({ ...home, learn_remaining: 0, review_due: 0 })
  open('/login', false)
  fireEvent.click(await screen.findByText('Create an account'))
  expect(screen.getByLabelText(/Name/)).not.toBeRequired()
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: user.email } })
  const password = screen.getByLabelText('Password')
  expect(password).toHaveAttribute('autocomplete', 'new-password')
  fireEvent.change(password, { target: { value: 'short' } })
  fireEvent.click(screen.getByText('Create account'))
  expect(screen.getByRole('alert')).toHaveTextContent('Password must be at least 8 characters')
  fireEvent.change(password, { target: { value: 'longer-password' } })
  fireEvent.click(screen.getByText('Create account'))
  await screen.findByText('Check in')
  expect(localStorage.getItem('thoth.user')).toBe(JSON.stringify(user))
  expect(localStorage.getItem('thoth.token')).toBe('session')
})

it('shows Try Demo only when demo_enabled is true and signs in without a password', async () => {
  reply({ allow_registration: false, demo_enabled: false })
  open('/login', false)
  await screen.findByRole('button', { name: 'Sign in' })
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  expect(screen.queryByRole('button', { name: 'Try Demo' })).toBeNull()
  cleanup()
  request.mockReset()

  const demoUser = { ...user, id: 42, email: 'demo@example.invalid', display_name: 'Demo Learner', is_demo: true }
  reply({ allow_registration: false, demo_enabled: true })
  reply({ token: 'demo-token', user: demoUser, reset: true })
  reply({ ...home, learn_remaining: 5, review_due: 6 })
  open('/login', false)
  fireEvent.click(await screen.findByRole('button', { name: 'Try Demo' }))
  await screen.findByText('Check in')
  expect(localStorage.getItem('thoth.user')).toBe(JSON.stringify(demoUser))
  expect(localStorage.getItem('thoth.token')).toBe('demo-token')
  expect(request.mock.calls[1][0]).toBe('/api/auth/demo')
})

it('shows Reset demo on Me only for demo users and reloads stats after reset', async () => {
  const stats = { checkins: [], streak_days: 4, totals: { learned: 6, mastered: 2, favorites: 3 }, decks: [deck] }
  reply(stats)
  open('/me')
  await screen.findByRole('button', { name: 'Sign out' })
  expect(screen.queryByRole('button', { name: 'Reset demo' })).toBeNull()
  cleanup()
  localStorage.clear()
  request.mockReset()

  const demoUser = { ...user, id: 42, email: 'demo@example.invalid', display_name: 'Demo Learner', is_demo: true }
  localStorage.setItem('thoth.user', JSON.stringify(demoUser))
  localStorage.setItem('thoth.token', 'demo-token')
  reply(stats)
  reply({ reset: true })
  reply(stats)
  render(<MemoryRouter initialEntries={['/me']}><App /><Location /></MemoryRouter>)
  const resetButton = await screen.findByRole('button', { name: 'Reset demo' })
  fireEvent.click(resetButton)
  await waitFor(() => expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/stats?days=30', '/api/demo/reset', '/api/stats?days=30']))
})

it.each([['Learn', '/learn'], ['Review', '/review']])('prefetches both sessions and unlocks audio on %s entry', async (label, path) => {
  const calls: string[] = []
  vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => { calls.push(screen.getByTestId('location').textContent!) })
  reply(home)
  reply({ hide_article_before_answer: false, items: [] })
  reply({ items: [] })
  open('/')
  await screen.findByText('Check in')
  expect(screen.getByRole('link', { name: 'Open Me' })).toHaveAttribute('href', '/me')
  expect(screen.queryByText(/streak/)).toBeNull()
  expect(screen.queryByText(/B1/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Learn 12' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Review 7' })).toBeVisible()
  const urls = ['/api/home', '/api/learn/session', '/api/review/session']
  await waitFor(() => expect(request.mock.calls.map(([url]) => url)).toEqual(urls))
  const button = screen.getByRole('button', { name: new RegExp('^' + label + '\\b') })
  fireEvent.focus(button)
  fireEvent.pointerDown(button)
  fireEvent.click(button)
  expect(calls).toEqual(['/'])
  expect(screen.getByTestId('location').textContent).toBe(path)
  expect(await screen.findByText(/done for today/)).toBeVisible()
  expect(request.mock.calls.map(([url]) => url)).toEqual(urls)
})

it('skips empty sessions even on focus and pointer down', async () => {
  reply({ ...home, learn_remaining: 0, review_due: 0 })
  open('/')
  await screen.findByText('Check in')
  for (const label of ['Learn', 'Review']) {
    const button = screen.getByRole('button', { name: new RegExp('^' + label + '\\b') })
    fireEvent.focus(button)
    fireEvent.pointerDown(button)
  }
  expect(request).toHaveBeenCalledOnce()
})

it('retries failed prefetches on focus and pointer down, without passing events as deck IDs', async () => {
  reply(home)
  reply({}, 503)
  reply({}, 503)
  reply({ items: [] })
  reply({ items: [] })
  open('/')
  await screen.findByText('Check in')
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3))
  fireEvent.focus(screen.getByRole('button', { name: /^Learn\b/ }))
  fireEvent.pointerDown(screen.getByRole('button', { name: /^Review\b/ }))
  expect(request.mock.calls.slice(3).map(([url]) => url)).toEqual(['/api/learn/session', '/api/review/session'])
})

it('retries a failed home request without showing fake counts', async () => {
  reply({}, 500)
  reply({ ...home, checked_in_today: true, learn_remaining: 0, review_due: 0 })
  open('/')
  const retry = await screen.findByText('Retry')
  const section = screen.getByLabelText("Today's study")
  expect(section).toHaveAttribute('aria-busy', 'false')
  expect(section.querySelector('[class~="bg-black/5"], [class~="bg-white/40"]')).toBeNull()
  expect(screen.getByText('Check in')).toBeVisible()
  expect(screen.getAllByText('—')).toHaveLength(2)
  fireEvent.click(retry)
  expect(await screen.findByText('Checked in')).toBeVisible()
})

it('clears expired credentials on protected API errors', async () => {
  reply({}, 401)
  reply({ allow_registration: false })
  open('/')
  await screen.findByRole('button', { name: 'Sign in' })
  expect(localStorage.length).toBe(0)
})

it('invalidates prefetched sessions and home when deck settings change', async () => {
  reply(home)
  reply({ items: [] })
  reply({ items: [] })
  reply({ checkins: [], streak_days: 0, totals: { learned: 0, mastered: 0, favorites: 0 }, decks: [deck] })
  reply({ ...deck, daily_new_limit: 25 })
  reply({ ...home, learn_remaining: 17 })
  reply({ items: [] })
  reply({ items: [] })
  open('/')
  await screen.findByText('Check in')
  await Promise.all([getLearnSessionCached(), getReviewSessionCached()])
  fireEvent.click(screen.getByRole('link', { name: 'Me' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  expect(screen.getByTestId('location')).toHaveTextContent('/me?tab=preferences')
  fireEvent.click(screen.getByLabelText('Increase Daily new'))
  await waitFor(() => expect(screen.getByLabelText('Increase Daily new')).toBeEnabled())
  fireEvent.click(screen.getByRole('link', { name: 'Home' }))
  await screen.findByRole('button', { name: 'Learn 17' })
  await waitFor(() => expect(request.mock.calls.slice(5).map(([url]) => url)).toEqual([
    '/api/home', '/api/learn/session', '/api/review/session',
  ]))
})

it('saves limits, switches local and deck preferences cleanly, and switches active deck', async () => {
  const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' })
  reply({ checkins: [{ date, learned_count: 1, reviewed_count: 1 }], streak_days: 2, totals: { learned: 3, mastered: 2, favorites: 1 }, decks: [deck, second] })
  reply({ decks: [deck, second] })
  reply({ ...second, is_active: true })
  reply({ checkins: [], streak_days: 2, totals: { learned: 3, mastered: 2 }, decks: [{ ...deck, is_active: false }, { ...second, is_active: true }] })
  reply({ ...second, is_active: true, daily_new_limit: 25 })
  reply({}, 500)
  reply({ ...second, is_active: true, daily_new_limit: 25, hide_article_before_answer: true })
  reply({ auto_play: 'off', article_colors: true, syllable_breaks: true, review_batch_size: 0 })
  reply({ auto_play: 'off', article_colors: false, syllable_breaks: true, review_batch_size: 0 })
  reply({ auto_play: 'off', article_colors: false, syllable_breaks: false, review_batch_size: 0 })
  reply({ auto_play: 'off', article_colors: false, syllable_breaks: false, review_batch_size: 20 })
  open('/me')
  fireEvent.click(await screen.findByRole('link', { name: 'Change deck' }))
  fireEvent.click(await screen.findByRole('button', { name: /Core Vocabulary/ }))
  await waitFor(() => expect(screen.getByRole('button', { name: /General Dutch/ })).toBeEnabled())
  expect(screen.getByRole('button', { name: /Core Vocabulary/ })).toBeDisabled()
  fireEvent.click(screen.getByRole('link', { name: 'Me' }))
  await screen.findByRole('heading', { name: second.name })
  fireEvent.click(screen.getByRole('button', { name: 'Preferences' }))
  expect(screen.getByRole('heading', { name: 'Preferences' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Back to Me' })).toHaveAttribute('href', '/me')
  fireEvent.click(screen.getByLabelText('Increase Daily new'))
  await waitFor(() => expect(screen.getByLabelText('Decrease Daily review')).toBeEnabled())
  expect(screen.getByLabelText('Daily new')).toHaveTextContent('25')
  fireEvent.click(screen.getByLabelText('Decrease Daily review'))
  await screen.findByRole('alert')
  expect(screen.getByLabelText('Daily review')).toHaveTextContent('100')

  const hideSwitch = screen.getByRole('switch', { name: 'Hide de/het' })
  fireEvent.click(hideSwitch)
  await waitFor(() => expect(hideSwitch).toBeEnabled())
  expect(hideSwitch).toBeChecked()

  const autoPlay = screen.getByRole('button', { name: 'Auto-play' })
  expect(autoPlay).toHaveTextContent('All')
  fireEvent.click(autoPlay)
  expect(autoPlay).toHaveTextContent('Off')
  fireEvent.click(screen.getByRole('switch', { name: 'Article colors' }))
  fireEvent.click(screen.getByRole('switch', { name: 'Syllable breaks' }))
  const batchGroup = screen.getByRole('group', { name: 'Review batch' })
  fireEvent.click(within(batchGroup).getByRole('button', { name: '20' }))
  expect(within(batchGroup).getByRole('button', { name: '20' })).toHaveAttribute('aria-pressed', 'true')
  expect(getPreferences()).toEqual({ autoPlay: 'off', articleColors: false, syllableBreaks: false, reviewBatchSize: 20 })

  await waitFor(() => expect(request.mock.calls
    .filter(([, options]) => options?.method === 'PATCH')
    .map(([url, options]) => [url, options?.method, JSON.parse(String(options?.body))])).toEqual([
    ['/api/decks/2/settings', 'PATCH', { is_active: true }],
    ['/api/decks/2/settings', 'PATCH', { daily_new_limit: 25 }],
    ['/api/decks/2/settings', 'PATCH', { daily_review_limit: 90 }],
    ['/api/decks/2/settings', 'PATCH', { hide_article_before_answer: true }],
    ['/api/preferences', 'PATCH', { auto_play: 'off' }],
    ['/api/preferences', 'PATCH', { article_colors: false }],
    ['/api/preferences', 'PATCH', { syllable_breaks: false }],
    ['/api/preferences', 'PATCH', { review_batch_size: 20 }],
  ]))
})

it.each([
  ['/decks', '/library', 'Library'],
  ['/decks?view=captures&page=2', '/library?view=captures&page=2', 'Captures'],
  ['/decks?tab=weak', '/library?tab=weak', 'Words'],
  ['/decks?tab=plan', '/me', 'Me'],
  ['/stats', '/me', 'Me'],
  ['/stats?tab=preferences', '/me?tab=preferences', 'Preferences'],
])('redirects %s to %s inside the authenticated shell', async (source, target, heading) => {
  if (target.startsWith('/me')) reply({ checkins: [], streak_days: 0, totals: { learned: 0, mastered: 0 }, decks: [deck] })
  if (heading === 'Words' || heading === 'Captures') reply({ items: [], total: 25 })
  if (heading === 'Captures') reply({})
  open(source)
  await screen.findByRole('heading', { level: 1, name: heading })
  if (heading === 'Captures') await screen.findByLabelText('Search captures')
  expect(screen.getByTestId('location').textContent).toBe(target)
})

it.each(['/stats', '/decks'])('guards legacy %s before loading any feature', async path => {
  reply({ allow_registration: false })
  open(path, false)
  await screen.findByLabelText('Email')
  expect(screen.getByTestId('location').textContent).toBe('/login')
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/health'])
})

it('shows four primary links and opens Library without speculative requests', async () => {
  open('/library')
  await screen.findByRole('heading', { name: 'Library' })
  const nav = within(screen.getByRole('navigation'))
  expect(nav.getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([
    ['Home', '/'], ['Practice', '/practice'], ['Library', '/library'], ['Me', '/me'],
  ])
  expect(nav.getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByLabelText('Look up Dutch word')).toHaveAttribute('placeholder', 'Search words')
  expect(screen.getByRole('button', { name: 'Capture' })).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Saved' })).toBeVisible()
  for (const [label, view] of [['Decks', 'decks'], ['Words', 'words&tab=favorites'], ['Sentences', 'sentences'], ['Notes', 'notes'], ['Captures', 'captures']]) {
    expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', '/library?view=' + view)
  }
  expect(request).not.toHaveBeenCalled()
})

it.each([
  ['favorites', 'Favorites', 'Remove', { is_favorite: false }],
  ['mastered', 'Mastered', 'Restore', { mastered: false }],
] as const)('loads the %s URL and removes a word after saving', async (tab, label, action, patch) => {
  const play = vi.spyOn(audioPlayer, 'play').mockResolvedValue()
  reply({ items: [word], total: 1 })
  reply({})
  open('/library?tab=' + tab)
  await screen.findByText('house')
  expect(screen.getByRole('tab', { selected: true })).toHaveTextContent(label)
  expect(request.mock.calls[0][0]).toBe('/api/words?filter=' + tab + '&page=1&limit=20')
  fireEvent.click(screen.getByLabelText('Play huis'))
  expect(play).toHaveBeenCalledWith(word.audio_word_url)
  fireEvent.click(screen.getByText(action))
  await waitFor(() => expect(screen.queryByText('house')).toBeNull())
  expect(request).toHaveBeenLastCalledWith('/api/words/3/flags', expect.objectContaining({ method: 'PATCH', body: JSON.stringify(patch) }))
})

it('loads Learned words and toggles favorites in place', async () => {
  reply({ items: [word], total: 1 })
  reply({ word_id: 3, status: 'learned', is_favorite: true })
  open('/library?tab=learned')
  await screen.findByText('house')
  expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Learned')
  const star = screen.getByRole('button', { name: 'Add favorite' })
  expect(star).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(star)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove favorite' })).toHaveAttribute('aria-pressed', 'true'))
  expect(screen.getByText('house')).toBeVisible()
  expect(request).toHaveBeenLastCalledWith('/api/words/3/flags', expect.objectContaining({
    method: 'PATCH',
    body: JSON.stringify({ is_favorite: true }),
  }))
})

it('displays 30 dates, weekly strip, statistics totals and plan progress, then signs out', async () => {
  const stop = vi.spyOn(audioPlayer, 'stop')
  const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' })
  reply({
    streak_days: 9,
    checkins: [{ date, learned_count: 7, reviewed_count: 2 }],
    totals: { learned: 3, mastered: 2, favorites: 6 },
    decks: [deck],
  })
  reply({ allow_registration: false })
  open('/me')
  expect(await screen.findByText('9 day streak')).toBeVisible()
  expect(screen.getByText('Learned 5/20')).toBeVisible()
  expect(screen.getByText('1 day left')).toBeVisible()
  const stats = within(screen.getByText('Statistics').closest('section')!)
  expect(stats.getByText('Today').closest('div')).toHaveTextContent('9words')
  expect(stats.getByText('Learned').closest('div')).toHaveTextContent('3words')
  expect(stats.getByText('Mastered').closest('div')).toHaveTextContent('2words')
  expect(stats.getByText('Favorites').closest('div')).toHaveTextContent('6words')
  expect(screen.getAllByRole('listitem')).toHaveLength(30)
  expect(screen.getAllByRole('listitem').at(-1)).toHaveAttribute('title', `${date}: 7 learned, 2 reviewed`)
  expect(screen.getByText(user.email)).toBeVisible()
  fireEvent.click(screen.getByText('Sign out'))
  await screen.findByRole('button', { name: 'Sign in' })
  expect(stop).toHaveBeenCalledOnce()
  expect(localStorage.length).toBe(0)
  expect(screen.getByTestId('location')).toHaveTextContent('/login')
})

it('keeps pagination and keyboard tab navigation in the URL', async () => {
  reply({ items: [word], total: 21 })
  reply({ items: [{ ...word, lemma: 'huizen' }], total: 21 })
  reply({ items: [], total: 0 })
  open('/library?tab=favorites')
  fireEvent.click(await screen.findByText('Next'))
  await screen.findByText('huizen')
  expect(screen.getByTestId('location')).toHaveTextContent('/library?tab=favorites&page=2')
  expect(request.mock.calls[1][0]).toBe('/api/words?filter=favorites&page=2&limit=20')
  fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'ArrowRight' })
  await screen.findByText('No learned words yet')
  expect(screen.getByRole('tab', { selected: true })).toHaveFocus()
  expect(screen.getByTestId('location')).toHaveTextContent('/library?tab=learned')
})

it('drops cached home and study data on a cross-tab account switch', async () => {
  reply(home)
  reply({ items: [] })
  reply({ items: [] })
  reply({ ...home, learn_remaining: 3, review_due: 0 })
  reply({ items: [] })
  open('/')
  await screen.findByText('Check in')
  await Promise.all([getLearnSessionCached(), getReviewSessionCached()])
  localStorage.setItem('thoth.user', JSON.stringify({ ...user, id: 2 }))
  localStorage.setItem('thoth.token', 'second')
  fireEvent(window, new StorageEvent('storage', { key: 'thoth.token' }))
  await screen.findByRole('button', { name: 'Learn 3' })
  await waitFor(() => expect(request.mock.calls.slice(3).map(([url]) => url)).toEqual([
    '/api/home', '/api/learn/session',
  ]))
})

it('leaves protected content when another tab signs out', async () => {
  reply({ ...home, learn_remaining: 0, review_due: 0 })
  reply({ allow_registration: false })
  open('/')
  await screen.findByText('Check in')
  localStorage.clear()
  fireEvent(window, new StorageEvent('storage', { key: 'thoth.token' }))
  await screen.findByRole('button', { name: 'Sign in' })
  expect(screen.queryByText('Check in')).toBeNull()
})

it('manages My Shelf, Catalog filtering, custom deck creation and deletion in Library', async () => {
  const pubActive = { ...deck, slug: 'dutch-general', level: 'b1-b2', is_public: true, in_shelf: true, content_version: 1 }
  const pubSecond = { ...second, slug: 'dutch-core', level: 'a1', is_public: true, in_shelf: true, content_version: 1 }
  const pubThird = { ...second, id: 3, slug: 'dutch-news', name: 'Newspapers', level: 'c1', is_public: true, in_shelf: false, content_version: 1 }
  const createdCustom = { ...second, id: 9, slug: 'user-1-abc', name: 'My Exam', level: 'b1', is_public: false, in_shelf: true, source_type: 'user', total_words: 0, learned_words: 0, mastered_words: 0, content_version: 1 }
  reply({ decks: [pubActive, pubSecond, pubThird] })
  reply({ removed: true })
  reply({ ...pubThird, in_shelf: true })
  reply(createdCustom, 201)
  reply({ deleted: true })
  reply({ decks: [pubActive, pubSecond, { ...pubThird, in_shelf: true }] })

  open('/library?view=decks')
  await screen.findByRole('tab', { name: 'My Shelf' })
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/decks'])
  expect(screen.queryByLabelText('Remove General Dutch from shelf')).toBeNull()
  fireEvent.click(screen.getByLabelText('Remove Core Vocabulary from shelf'))
  await waitFor(() => expect(screen.queryByRole('button', { name: /Core Vocabulary/ })).toBeNull())

  fireEvent.click(screen.getByRole('tab', { name: 'Catalog' }))
  expect(screen.getByRole('button', { name: 'B1–B2' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'C1' }))
  expect(screen.queryByRole('button', { name: /^General Dutch/ })).toBeNull()
  expect(screen.getByRole('button', { name: /^Newspapers/ })).toBeVisible()
  fireEvent.click(screen.getByLabelText('Add Newspapers to shelf'))
  await waitFor(() => expect(screen.queryByLabelText('Add Newspapers to shelf')).toBeNull())

  fireEvent.click(screen.getByRole('button', { name: 'New deck' }))
  fireEvent.change(screen.getByLabelText('Deck name'), { target: { value: 'My Exam' } })
  fireEvent.click(screen.getByRole('button', { name: 'B1' }))
  fireEvent.click(screen.getByRole('button', { name: 'Create' }))
  expect(await screen.findByRole('button', { name: /^My Exam/ })).toBeVisible()
  expect(screen.getByRole('button', { name: /^Newspapers/ })).toBeVisible()

  fireEvent.click(screen.getByLabelText('Delete My Exam'))
  fireEvent.click(screen.getByLabelText('Confirm delete My Exam'))
  await waitFor(() => expect(screen.queryByRole('button', { name: /^My Exam/ })).toBeNull())
  await screen.findByRole('button', { name: /^General Dutch/ })

  expect(request.mock.calls.slice(1).map(([url, options]) => [url, options?.method ?? 'GET'])).toEqual([
    ['/api/decks/2/shelf', 'DELETE'],
    ['/api/decks/3/settings', 'PATCH'],
    ['/api/decks', 'POST'],
    ['/api/decks/9', 'DELETE'],
    ['/api/decks', 'GET'],
  ])
})

it('opens AddToDeckSheet from Library without extra mount fetches and shows empty prompt', async () => {
  reply({ items: [word], total: 1 })
  reply({ decks: [deck] })
  open('/library?tab=favorites')
  await screen.findByText('house')
  expect(request).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByLabelText('Add huis to deck'))
  const dialog = within(await screen.findByRole('dialog'))
  await dialog.findByText('No custom decks yet')
  expect(dialog.getByRole('link', { name: 'Create in Library' })).toHaveAttribute('href', '/library?view=decks')
})

it('shows study time and hydrates server preferences in Me without drills or inline deck controls', async () => {
  reply({
    preferences: { auto_play: 'off', article_colors: false, syllable_breaks: true, review_batch_size: 50 },
    checkins: [],
    streak_days: 3,
    totals: { learned: 4, mastered: 1, favorites: 2, weak: 4, today_study_seconds: 725 },
    decks: [deck],
  })
  open('/me')
  expect(await screen.findByText('Today 12 min')).toBeVisible()
  expect(screen.queryByRole('link', { name: /Sprint|Spelling|Verbs|Audio Walk|Weak words/ })).toBeNull()
  expect(screen.queryByRole('tablist')).toBeNull()
  expect(screen.getByRole('link', { name: 'Change deck' })).toHaveAttribute('href', '/library?view=decks')
  await waitFor(() => expect(getPreferences()).toEqual({
    autoPlay: 'off', articleColors: false, syllableBreaks: true, reviewBatchSize: 50,
  }))
})

it('links the Practice drills, unlocks audio and shows the weak count when available', async () => {
  const unlock = vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => {})
  reply({ totals: { weak: 4 } })
  open('/practice')
  const sprint = await screen.findByRole('link', { name: 'de/het Sprint' })
  expect(sprint).toHaveAttribute('href', '/practice/articles')
  const spelling = screen.getByRole('link', { name: 'Spelling' })
  expect(spelling).toHaveAttribute('href', '/practice/spelling')
  const verbs = screen.getByRole('link', { name: 'Verbs' })
  expect(verbs).toHaveAttribute('href', '/practice/verbs')
  const audioWalk = screen.getByRole('link', { name: 'Audio Walk' })
  expect(audioWalk).toHaveAttribute('href', '/practice/audio')
  const weakLink = await screen.findByRole('link', { name: /Weak words/ })
  expect(weakLink).toHaveAttribute('href', '/review?mode=weak')
  expect(weakLink).toHaveTextContent('4')
  expect(screen.getByRole('heading', { name: 'Grammar' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Word order' })).toHaveAttribute('href', '/practice/grammar/v2')
  expect(screen.getByRole('link', { name: 'Separable verbs' })).toHaveAttribute('href', '/practice/grammar/separable')
  expect(screen.queryByRole('searchbox')).toBeNull()
  reply({ items: [] })
  fireEvent.click(weakLink)
  expect(unlock).toHaveBeenCalledOnce()
  expect(screen.getByTestId('location').textContent).toBe('/review?mode=weak')
  await screen.findByRole('link', { name: 'Back to Practice' })
})

it.each([200, 503])('keeps Practice usable while stats are pending and after a %s response with no weak words', async status => {
  let finish!: (value: Response) => void
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  open('/practice')
  await screen.findByRole('link', { name: 'Spelling' })
  expect(screen.queryByText('Weak words')).toBeNull()
  expect(screen.queryByText('Mistakes')).toBeNull()
  await act(async () => finish(Response.json({ totals: { weak: 0, mistakes: 0 } }, { status })))
  expect(screen.getByRole('link', { name: 'Audio Walk' })).toBeVisible()
  expect(screen.queryByText('Weak words')).toBeNull()
  expect(screen.queryByText('Mistakes')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('shows the Mistakes card on Practice when totals.mistakes is positive', async () => {
  reply({ totals: { weak: 0, mistakes: 3 } })
  open('/practice')
  const card = await screen.findByRole('link', { name: /Mistakes\s*3\s*Start/i })
  expect(card).toHaveAttribute('href', '/practice/mistakes')
  expect(screen.getByRole('link', { name: 'Sentence Cloze' })).toHaveAttribute('href', '/practice/cloze')
})

it('manages Weak words, saved Sentences, and word Notes inside Library', async () => {
  const play = vi.spyOn(audioPlayer, 'play').mockResolvedValue()
  reply({ items: [word], total: 1 })
  reply({ is_favorite: true })
  reply({
    items: [{ id: 12, word_id: 3, nl: 'Dit is ons huis.', en: 'This is our house.', audio_url: '/audio/sent.mp3', source_type: 'word_example', created_at: '' }],
    total: 1, page: 1, limit: 20,
  })
  reply({ deleted: true })
  reply({
    items: [{ word_id: 3, lemma: 'huis', article: 'het', en: 'house', note: 'het huis, de huizen', audio_word_url: '/audio/huis.mp3', updated_at: '' }],
    total: 1, page: 1, limit: 20,
  })
  reply({ word_id: 3, note: '', updated_at: null })

  open('/library?tab=weak')
  await screen.findByText('house')
  expect(screen.getByRole('link', { name: /Review weak/ })).toHaveAttribute('href', '/review?mode=weak')
  fireEvent.click(screen.getByRole('button', { name: 'Add favorite' }))
  await waitFor(() => expect(request.mock.calls[1]).toEqual(['/api/words/3/flags', expect.objectContaining({ method: 'PATCH' })]))

  fireEvent.click(screen.getByRole('link', { name: 'Back to Library' }))
  fireEvent.click(screen.getByRole('link', { name: 'Sentences' }))
  await screen.findByText('Dit is ons huis.')
  fireEvent.click(screen.getByLabelText('Play sentence'))
  expect(play).toHaveBeenCalledWith('/audio/sent.mp3')
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  await waitFor(() => expect(screen.getByText('No saved sentences yet')).toBeVisible())
  expect(request.mock.calls[3]).toEqual(['/api/sentences/12', expect.objectContaining({ method: 'DELETE' })])

  fireEvent.click(screen.getByRole('link', { name: 'Back to Library' }))
  fireEvent.click(screen.getByRole('link', { name: 'Notes' }))
  await screen.findByText('het huis, de huizen')
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
  await waitFor(() => expect(screen.getByText('No word notes yet')).toBeVisible())
  expect(request.mock.calls[5]).toEqual(['/api/words/3/note', expect.objectContaining({
    method: 'PUT',
    body: JSON.stringify({ note: '' }),
  })])
})

it('searches corpus examples inside Library Sentences, filters by register, bookmarks, looks up words, and restores saved list', async () => {
  reply({ items: [], total: 0, page: 1, limit: 20 })
  reply({
    query: 'wachten op',
    has_more: false,
    items: [
      { id: 401, nl: 'We wachten op antwoord.', en: 'We wait for an answer.', register: 'formal', word_count: 4, highlights: ['wachten', 'op'] },
    ],
  })
  reply({
    query: 'wachten op',
    has_more: false,
    items: [
      { id: 402, nl: 'Ik wacht op jou.', en: 'I wait for you.', register: 'spoken', word_count: 4, highlights: ['wacht', 'op'] },
    ],
  })
  reply({
    id: 88,
    word_id: null,
    nl: 'Ik wacht op jou.',
    en: 'I wait for you.',
    audio_url: null,
    source_type: 'corpus',
    created_at: '',
  }, 201)
  reply({
    query: 'jou',
    lemma: 'jij',
    in_words: false,
    entries: [{ pos: 'pron', article: null, ipa: null, senses: ['you'] }],
  })
  reply({
    items: [
      { id: 88, word_id: null, nl: 'Ik wacht op jou.', en: 'I wait for you.', audio_url: null, source_type: 'corpus', created_at: '' },
    ],
    total: 1,
    page: 1,
    limit: 20,
  })

  open('/library?view=sentences')
  await screen.findByText('No saved sentences yet')

  fireEvent.change(screen.getByLabelText('Search Dutch examples'), { target: { value: 'wachten op' } })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  await screen.findByText('We wait for an answer.')
  expect(request.mock.calls[1][0]).toBe('/api/corpus/search?q=wachten+op&limit=10')

  fireEvent.click(screen.getByRole('button', { name: 'Spoken' }))
  await screen.findByText('I wait for you.')
  expect(request.mock.calls[2][0]).toBe('/api/corpus/search?q=wachten+op&register=spoken&limit=10')

  fireEvent.click(screen.getByRole('button', { name: 'Save sentence' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove saved sentence' })).toHaveAttribute('aria-pressed', 'true'))
  expect(JSON.parse(String(request.mock.calls[3][1]?.body))).toEqual({
    nl: 'Ik wacht op jou.',
    en: 'I wait for you.',
    source_type: 'corpus',
    target_forms: ['wacht', 'op'],
  })

  fireEvent.click(screen.getByText('jou'))
  const dialog = within(await screen.findByRole('dialog'))
  await dialog.findByText('you')
  fireEvent.click(dialog.getByLabelText('Close'))

  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
  await screen.findByText('Ik wacht op jou.')
  expect(request.mock.calls[5][0]).toBe('/api/sentences?page=1&limit=20')
})
