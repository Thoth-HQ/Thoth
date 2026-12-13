import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from '../App'
import { audioPlayer } from '../audio/player'

const user = { id: 1, email: 'learner@example.org', display_name: 'Eva', role: 'user', created_at: '' }
const deck = {
  id: 1, name: '通用主力词', is_active: true, daily_new_limit: 20, daily_review_limit: 100,
  hide_article_before_answer: false, learned_words: 3, mastered_words: 2, total_words: 20,
}
const second = { ...deck, id: 2, name: '核心基础词', is_active: false }
const home = { learn_remaining: 12, review_due: 7, streak_days: 4, checked_in_today: false }
const word = { id: 3, lemma: 'huis', article: 'het', senses: [{ en: 'house' }], audio_word_url: '/audio/huis.mp3' }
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
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('protects private routes and preserves email after invalid credentials', async () => {
  reply({ allow_registration: false })
  reply({}, 401)
  open('/stats', false)
  const email = await screen.findByLabelText('邮箱')
  fireEvent.change(email, { target: { value: user.email } })
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'incorrect' } })
  fireEvent.click(screen.getByRole('button', { name: '登录' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('邮箱或密码不正确')
  expect(email).toHaveValue(user.email)
  expect(screen.queryByText('注册账号')).toBeNull()
  expect(screen.getByTestId('location')).toHaveTextContent('/login')
})

it('offers registration only when allowed and persists the resulting session', async () => {
  reply({ allow_registration: true })
  reply({ token: 'session', user })
  reply(home)
  open('/login', false)
  fireEvent.click(await screen.findByText('注册账号'))
  expect(screen.getByLabelText(/昵称/)).not.toBeRequired()
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: user.email } })
  const password = screen.getByLabelText('密码')
  expect(password).toHaveAttribute('autocomplete', 'new-password')
  fireEvent.change(password, { target: { value: 'short' } })
  fireEvent.click(screen.getByText('创建账号'))
  expect(screen.getByRole('alert')).toHaveTextContent('密码至少需要 8 位字符')
  fireEvent.change(password, { target: { value: 'longer-password' } })
  fireEvent.click(screen.getByText('创建账号'))
  await screen.findByText('签到')
  expect(localStorage.getItem('thoth.user')).toBe(JSON.stringify(user))
  expect(localStorage.getItem('thoth.token')).toBe('session')
})

it.each([['Learn', '/learn'], ['Review', '/review']])('unlocks audio in the %s gesture before leaving home', async (label, path) => {
  const calls: string[] = []
  vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => { calls.push(screen.getByTestId('location').textContent!) })
  reply(home)
  reply(path === '/learn' ? { hide_article_before_answer: false, items: [] } : { items: [] })
  open('/')
  await screen.findByText('签到')
  expect(screen.getByText('4d streak')).toBeVisible()
  expect(screen.queryByText(/Auto/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Learn 12' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Review 7' })).toBeVisible()
  fireEvent.click(screen.getByText(label))
  expect(calls).toEqual(['/'])
  expect(screen.getByTestId('location').textContent).toBe(path)
  await screen.findByText(/已全部完成/)
})

it('retries a failed home request without showing fake counts', async () => {
  reply({}, 500)
  reply({ ...home, checked_in_today: true })
  open('/')
  const retry = await screen.findByText('重试')
  const section = screen.getByLabelText('今日学习')
  expect(section).toHaveAttribute('aria-busy', 'false')
  expect(section.querySelector('[class~="bg-black/5"], [class~="bg-white/40"]')).toBeNull()
  expect(screen.getByText('签到')).toBeVisible()
  expect(screen.getAllByText('—')).toHaveLength(2)
  fireEvent.click(retry)
  expect(await screen.findByText('已签到')).toBeVisible()
})

it('clears expired credentials on protected API errors', async () => {
  reply({}, 401)
  reply({ allow_registration: false })
  open('/')
  await screen.findByText('登录')
  expect(localStorage.length).toBe(0)
})

it('saves limits and article preference, rolls back failures and switches decks', async () => {
  reply({ decks: [deck, second] })
  reply({ ...deck, daily_new_limit: 25 })
  reply({}, 500)
  reply({ ...deck, daily_new_limit: 25, hide_article_before_answer: true })
  reply({ ...second, is_active: true })
  open('/decks')
  fireEvent.click(await screen.findByLabelText('增加每日新词'))
  await waitFor(() => expect(screen.getByLabelText('减少每日复习')).toBeEnabled())
  expect(screen.getByLabelText('每日新词')).toHaveTextContent('25')
  fireEvent.click(screen.getByLabelText('减少每日复习'))
  await screen.findByRole('alert')
  expect(screen.getByLabelText('每日复习')).toHaveTextContent('100')
  fireEvent.click(screen.getByRole('switch'))
  await waitFor(() => expect(screen.getByRole('switch')).toBeEnabled())
  expect(screen.getByRole('switch')).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: /核心基础词/ }))
  await waitFor(() => expect(screen.getByRole('button', { name: /通用主力词/ })).toBeEnabled())
  expect(screen.getByRole('heading')).toHaveTextContent(second.name)
  expect(request.mock.calls.slice(1).map(([url, options]) => [url, options?.method, JSON.parse(String(options?.body))])).toEqual([
    ['/api/decks/1/settings', 'PATCH', { daily_new_limit: 25 }],
    ['/api/decks/1/settings', 'PATCH', { daily_review_limit: 90 }],
    ['/api/decks/1/settings', 'PATCH', { hide_article_before_answer: true }],
    ['/api/decks/2/settings', 'PATCH', { is_active: true }],
  ])
})

it.each([
  ['favorites', '生词本', '取消收藏', { is_favorite: false }],
  ['mastered', '熟词本', '恢复学习', { mastered: false }],
] as const)('loads the %s URL and removes a word after saving', async (tab, label, action, patch) => {
  const play = vi.spyOn(audioPlayer, 'play').mockResolvedValue()
  reply({ items: [word], total: 1 })
  reply({})
  open('/decks?tab=' + tab)
  await screen.findByText('house')
  expect(screen.getByRole('tab', { selected: true })).toHaveTextContent(label)
  expect(request.mock.calls[0][0]).toBe('/api/words?filter=' + tab + '&page=1&limit=20')
  fireEvent.click(screen.getByLabelText('播放 huis'))
  expect(play).toHaveBeenCalledWith(word.audio_word_url)
  fireEvent.click(screen.getByText(action))
  await waitFor(() => expect(screen.queryByText('house')).toBeNull())
  expect(request).toHaveBeenLastCalledWith('/api/words/3/flags', expect.objectContaining({ method: 'PATCH', body: JSON.stringify(patch) }))
})

it('displays 30 dates, current totals and deck progress, then signs out', async () => {
  const stop = vi.spyOn(audioPlayer, 'stop')
  const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' })
  reply({ streak_days: 9, checkins: [{ date, learned_count: 7, reviewed_count: 2 }], totals: { learned: 3, mastered: 2 }, decks: [deck] })
  reply({ allow_registration: false })
  open('/stats')
  expect(await screen.findByText('9')).toBeVisible()
  expect(screen.getAllByRole('listitem')).toHaveLength(30)
  expect(screen.getAllByRole('listitem').at(-1)).toHaveAttribute('title', date + ' 新学 7，复习 2')
  expect(screen.getByText('5 / 20')).toBeVisible()
  expect(screen.getByText(user.email)).toBeVisible()
  fireEvent.click(screen.getByText('退出登录'))
  await screen.findByText('登录')
  expect(stop).toHaveBeenCalledOnce()
  expect(localStorage.length).toBe(0)
  expect(screen.getByTestId('location')).toHaveTextContent('/login')
})

it('keeps pagination and keyboard tab navigation in the URL', async () => {
  reply({ items: [word], total: 21 })
  reply({ items: [{ ...word, lemma: 'huizen' }], total: 21 })
  reply({ items: [], total: 0 })
  open('/decks?tab=favorites')
  fireEvent.click(await screen.findByText('下一页'))
  await screen.findByText('huizen')
  expect(screen.getByTestId('location')).toHaveTextContent('/decks?tab=favorites&page=2')
  expect(request.mock.calls[1][0]).toBe('/api/words?filter=favorites&page=2&limit=20')
  fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'ArrowRight' })
  await screen.findByText('还没有熟词')
  expect(screen.getByRole('tab', { selected: true })).toHaveFocus()
  expect(screen.getByTestId('location')).toHaveTextContent('/decks?tab=mastered')
})

it('leaves protected content when another tab signs out', async () => {
  reply(home)
  reply({ allow_registration: false })
  open('/')
  await screen.findByText('签到')
  localStorage.clear()
  fireEvent(window, new StorageEvent('storage', { key: 'thoth.token' }))
  await screen.findByText('登录')
  expect(screen.queryByText('签到')).toBeNull()
})
