import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { audioPlayer } from '../audio/player'
import { WordDetail } from '../components/WordDetail'
import { invalidateStudyCache, peekLearnSession, peekReviewSession, prefetchLearnSession, setCacheUser } from '../session/cache'
import { loadLearnCheckpoint } from '../session/learnCheckpoint'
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
const learn = { deck: { id: 7 }, hide_article_before_answer: true, items: [{ word, choices }] }
const intervals = { good: { label: '8 天' }, hard: { label: '3 天' }, again: { label: '1 天' } }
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
  vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => {})
  vi.spyOn(audioPlayer, 'play').mockResolvedValue()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('renders a prefetched Learn word synchronously with a single session request', async () => {
  reply(learn)
  prefetchLearnSession()
  await waitFor(() => expect(peekLearnSession()).toBeDefined())
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  expect(screen.getByText('wagen')).toBeVisible()
  expect(screen.queryByText('正在加载')).toBeNull()
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0][0]).toBe('/api/learn/session')
  await waitFor(() => expect(audio.mock.calls).toEqual([['/wagen.mp3'], ['/call.mp3']]))
})

it.each(['learn', 'review'])('warms the current and next two %s words and examples as the queue moves', async mode => {
  const items = ['wagen', 'eten', 'huis', 'boot'].map((lemma, i) => ({
    word: { ...word, id: i + 1, lemma, audio_word_url: '/' + lemma + '.mp3' }, choices, intervals,
  }))
  reply({ deck: learn.deck, items })
  if (mode === 'review') reply({})
  render(<MemoryRouter>{mode === 'learn' ? <LearnPage userId={1} /> : <ReviewPage />}</MemoryRouter>)
  await screen.findByText('wagen')
  await waitFor(() => expect(audio.mock.calls.map(([url]) => url)).toEqual([
    '/wagen.mp3', '/call.mp3', '/eten.mp3', '/huis.mp3',
  ]))
  click('看答案')
  click(mode === 'learn' ? '下一词' : '认识')
  await screen.findByText('eten')
  expect(audio).toHaveBeenLastCalledWith('/boot.mp3')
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
  for (const [tab, text] of [['词组搭配', 'een poging wagen'], ['派生', 'waagstuk'], ['词根', 'verb stem'], ['近义', 'more specific']]) {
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
  await screen.findByText('wagen')
  expect(screen.queryByText('de')).toBeNull()
  expect(screen.queryByText('een voertuig')).toBeNull()
  for (const { en } of choices) expect(screen.getByText(en).closest('button')?.textContent).toBe('noun' + en)
  key('1')
  click('下一词')
  expect(screen.getByLabelText('掌握进度 1 / 3')).toBeVisible()
  expect(screen.queryByText('vehicle')).toBeNull()
  click('提示一下')
  expect(screen.getByText('vehicle')).toBeVisible()
  expect(audioPlayer.play).toHaveBeenLastCalledWith('/wagen.mp3')
  click('认识')
  if (mistake) {
    click('记错了')
    expect(screen.getByLabelText('掌握进度 1 / 3')).toBeVisible()
    expect(screen.getByText('poging')).toBeVisible()
    click('认识')
  }
  click('下一词')
  click('认识')
  expect(screen.getByLabelText('掌握进度 3 / 3')).toBeVisible()
  expect(screen.getByLabelText('撤销')).toBeEnabled()
  click('下一词')
  click('下一词')
  await screen.findByRole('alert')
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[1][0]).toBe('/api/learn/graduate')
  expect(body(1)).toEqual({ word_id: 1, had_errors: mistake })
  click('下一词')
  await screen.findByText('今日新词已全部完成')
  expect(peekLearnSession()).toBeUndefined()
  expect(body(2)).toEqual(body(1))
  expect(operationKey(2)).toBe(operationKey(1))
  expect(screen.queryByLabelText('撤销')).toBeNull()
})

it('resumes one and two dots after reload and clears the checkpoint on graduation', async () => {
  function open() {
    reply(learn)
    return render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  }
  let page = open()
  await screen.findByText('wagen')
  for (const stage of [1, 2]) {
    click(stage === 1 ? 'vehicle' : '认识')
    click('下一词')
    page.unmount()
    invalidateStudyCache()
    page = open()
    expect(await screen.findByLabelText(`掌握进度 ${stage} / 3`)).toBeVisible()
    expect(screen.getByLabelText('撤销')).toBeDisabled()
    expect(screen.getByText(stage === 1 ? 'garage' : 'poging')).toBeVisible()
  }
  reply({})
  click('认识')
  click('下一词')
  await screen.findByText('今日新词已全部完成')
  expect(localStorage.getItem('thoth.learn.checkpoint.v1')).toBeNull()
})

it.each(['graduate', '标为熟词', '收藏'])('preserves the other word’s progress on a %s conflict', async action => {
  const other = { word: { ...word, id: 2, lemma: 'deur' }, choices }
  reply({ ...learn, items: [...learn.items, other] })
  reply({}, 409)
  reply({ ...learn, items: [other] })
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByText('wagen')
  for (const answer of ['vehicle', 'door', '认识', '不认识']) {
    click(answer)
    click('下一词')
  }
  if (action === 'graduate') {
    click('认识')
    click('下一词')
    expect(body(1)).toEqual({ word_id: 1, had_errors: false })
  } else {
    fireEvent.click(screen.getByLabelText(action))
    expect(request.mock.calls[1][0]).toBe('/api/words/1/flags')
  }
  await screen.findByText('学习队列已同步')
  expect(request.mock.calls[2][0]).toBe('/api/learn/session')
  expect(screen.getByText('deur')).toBeVisible()
  expect(screen.getByLabelText('掌握进度 1 / 3')).toBeVisible()
  expect(screen.getByLabelText('撤销')).toBeDisabled()
  expect(loadLearnCheckpoint(1, learn.deck.id)?.queue).toEqual([
    { wordId: 2, stage: 1, sessionErrors: 1, lastExampleIndex: 0 },
  ])
})

it('does not transfer green dots to an overlapping word in a different deck', async () => {
  reply(learn)
  reply({}, 409)
  reply({ ...learn, deck: { id: 8 } })
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByText('wagen')
  click('vehicle')
  click('下一词')
  fireEvent.click(screen.getByLabelText('标为熟词'))
  await screen.findByText('学习队列已同步')
  expect(screen.getByLabelText('掌握进度 0 / 3')).toBeVisible()
  expect(loadLearnCheckpoint(1, learn.deck.id)).toBeNull()
  expect(loadLearnCheckpoint(1, 8)?.queue[0].stage).toBe(0)
})

it('clears local undo after graduation with another word still in the queue', async () => {
  reply({ ...learn, items: [...learn.items, { word: { ...word, id: 2, lemma: 'deur' }, choices }] })
  reply({})
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByText('wagen')
  for (let stage = 0; stage < 3; stage++) {
    click(stage ? '认识' : 'vehicle')
    click('下一词')
    if (stage < 2) {
      click('看答案')
      click('下一词')
    }
  }
  await screen.findByText('1/2')
  expect(screen.getByLabelText('撤销')).toBeDisabled()
  expect(screen.getByText('deur')).toBeVisible()
})

it('looks up split words, displays multiple parts of speech and handles missing audio', async () => {
  reply({ items: [{ word, intervals }] })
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
  expect(screen.getByText('看答案')).toBeVisible()
  fireEvent.click(dialog.getByLabelText('播放 bellen'))
  expect(audioPlayer.unlock).toHaveBeenCalledOnce()
  expect(vi.mocked(audioPlayer.unlock).mock.invocationCallOrder[0]).toBeLessThan(request.mock.invocationCallOrder[2])
  await dialog.findByText('暂无在线发音')
  key('Escape')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('uses the deck filter, retries failed ratings and repeats forgotten words before completing', async () => {
  reply({ items: [{ word, intervals }] })
  request.mockRejectedValueOnce(new TypeError())
  reply({ intervals: { ...intervals, good: { label: '5 天' } } })
  reply({ already_reviewed: false })
  reply({})
  render(<MemoryRouter initialEntries={['/review?deck_id=7']}><ReviewPage /></MemoryRouter>)
  await screen.findByText('看答案')
  expect(request.mock.calls[0][0]).toBe('/api/review/session?deck_id=7')
  key(' ')
  for (const { label } of Object.values(intervals)) expect(screen.getByText(label)).toBeVisible()
  click('忘记')
  await screen.findByRole('alert')
  key('3')
  await screen.findByText('稍后将再次复习该词')
  expect(peekReviewSession(7)).toBeUndefined()
  expect(screen.getByText('0/1')).toBeVisible()
  expect(body(2)).toEqual({ word_id: 1, rating: 'again' })
  expect(operationKey(2)).toBe(operationKey(1))
  click('看答案')
  expect(screen.getByText('5 天')).toBeVisible()
  expect(screen.queryByText('8 天')).toBeNull()
  click('忘记')
  await screen.findByText('看答案')
  expect(operationKey(3)).not.toBe(operationKey(2))
  click('看答案')
  expect(screen.getByText('5 天')).toBeVisible()
  click('认识')
  await screen.findByText('今日到期复习已全部完成')
  expect(body(4)).toEqual({ word_id: 1, rating: 'good' })
})

it('persists favorites across local undo and commits mastered words', async () => {
  reply(learn)
  reply({ is_favorite: true })
  reply({})
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByText('看答案')
  click('看答案')
  click('下一词')
  fireEvent.click(screen.getByLabelText('收藏'))
  await waitFor(() => expect(screen.getByLabelText('收藏')).toHaveAttribute('aria-pressed', 'true'))
  expect(peekLearnSession()).toBeUndefined()
  fireEvent.click(screen.getByLabelText('撤销'))
  expect(screen.getByLabelText('收藏')).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByLabelText('标为熟词'))
  await screen.findByText('今日新词已全部完成')
  expect(body(1)).toEqual({ is_favorite: true })
  expect(body(2)).toEqual({ mastered: true })
})

it('retries lookup, follows alternatives and distinguishes missing forms', async () => {
  reply({ items: [{ word, intervals }] })
  reply({}, 503)
  reply({ lemma: 'bel', alternatives: ['bellen'], audio_url: '/bel.mp3' })
  reply({}, 404)
  render(<MemoryRouter><ReviewPage /></MemoryRouter>)
  const trigger = await screen.findByText('bel')
  trigger.focus()
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByText('重试'))
  fireEvent.click(await screen.findByLabelText('播放 bel'))
  expect(audioPlayer.play).toHaveBeenLastCalledWith('/bel.mp3')
  click('bellen')
  await screen.findByText('词典未收录该词形')
  expect(request.mock.calls[3][0]).toBe('/api/lookup?word=bellen')
  fireEvent.click(screen.getByRole('dialog'))
  expect(trigger).toHaveFocus()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('places a forgotten word after three other cards in a short queue', async () => {
  const items = ['wagen', 'eten', 'huis', 'boot'].map((lemma, i) => ({
    word: { ...word, id: i + 1, lemma }, intervals,
  }))
  reply({ items })
  for (const item of items) reply({ word_id: item.word.id })
  render(<MemoryRouter><ReviewPage /></MemoryRouter>)
  for (const [i, item] of items.entries()) {
    await screen.findByRole('heading', { name: item.word.lemma })
    click('看答案')
    click(i ? '模糊' : '忘记')
  }
  await screen.findByRole('heading', { name: 'wagen' })
  expect(screen.getByText('3/4')).toBeVisible()
  expect(body(4)).toEqual({ word_id: 4, rating: 'hard' })
})

it.each([true, false])('resyncs a conflicting graduation without clearing the screen (empty: %s)', async empty => {
  reply(learn)
  reply({ error: 'Conflict' }, 409)
  let resolve!: (response: Response) => void
  request.mockReturnValueOnce(new Promise<Response>(done => { resolve = done }))
  render(<MemoryRouter><LearnPage userId={1} /></MemoryRouter>)
  await screen.findByText('wagen')
  for (const answer of ['vehicle', '认识', '认识']) {
    click(answer)
    click('下一词')
  }
  await screen.findByText('学习队列已更新，正在重新同步')
  expect(screen.getByText('下一词')).toBeDisabled()
  expect(screen.queryByText('正在加载')).toBeNull()
  expect(request.mock.calls[2][0]).toBe('/api/learn/session')
  const items = empty ? [] : [{ word: { ...word, id: 2, lemma: 'deur' }, choices }]
  resolve(Response.json({ ...learn, items }))
  await screen.findByText(empty ? '今日新词已全部完成' : 'deur')
  expect(screen.getByRole('status')).toHaveTextContent('学习队列已同步')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(request).toHaveBeenCalledTimes(3)
})

it('skips both conflicting and already reviewed forgotten words and retains the notice at completion', async () => {
  reply({ items: [{ word, intervals }, { word: { ...word, id: 2, lemma: 'deur', examples: [] }, intervals }] })
  reply({ error: 'Conflict' }, 409)
  reply({ already_reviewed: true })
  render(<MemoryRouter><ReviewPage /></MemoryRouter>)
  for (const next of ['deur', '今日到期复习已全部完成']) {
    fireEvent.click(await screen.findByText('看答案'))
    click('忘记')
    await screen.findByText(next)
    expect(screen.getByRole('status')).toHaveTextContent('该词状态已在其他设备更新')
    expect(screen.queryByRole('alert')).toBeNull()
  }
})

it('links to decks when the requested review deck does not exist', async () => {
  reply({}, 404)
  render(<MemoryRouter initialEntries={['/review?deck_id=999']}><ReviewPage /></MemoryRouter>)
  await screen.findByText('未找到该词书')
  expect(screen.getByRole('link')).toHaveAttribute('href', '/decks')
  expect(screen.queryByText('重试')).toBeNull()
})

it.each(['blocked', 'error'] as const)('scopes %s playback messages to the matching example', status => {
  vi.spyOn(audioPlayer, 'getState').mockReturnValue({ status, currentUrl: '/call.mp3' })
  render(<WordDetail word={word} onLookup={vi.fn()} />)
  const message = screen.getByRole('status')
  expect(message).toHaveTextContent(status === 'blocked' ? '请手动播放发音' : '发音加载失败')
  expect(screen.getByLabelText('播放例句').parentElement).toContainElement(message)
})

it('keeps expansion tabs usable when enrichment fields are null', () => {
  render(<WordDetail word={{ ...word, collocations: null, derivatives: null, morphology: null, synonyms: null }} onLookup={vi.fn()} />)
  for (const tab of screen.getAllByRole('tab')) {
    fireEvent.click(tab)
    expect(screen.getByRole('tabpanel')).toHaveTextContent('暂无记录')
  }
})
