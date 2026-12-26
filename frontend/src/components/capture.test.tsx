import 'fake-indexeddb/auto'
import '@testing-library/jest-dom/vitest'
import { IDBFactory } from 'fake-indexeddb'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setToken } from '../api/client'
import { audioPlayer } from '../audio/player'
import { LibraryPage } from '../pages/LibraryPage'
import { setCacheUser } from '../session/cache'
import * as captureMedia from '../session/captureMedia'
import { listCaptures, saveCapture, setCaptureStoreForTest, type LocalCapture } from '../session/captureStore'
import { DemoModeProvider } from '../session/demoMode'
import { setExtrasUser, setWordNoteLocal } from '../session/extrasStore'
import { setIDBFactoryForTest, setPackStoreUser, syncActiveDeckAndProgress } from '../session/packStore'
import { setPreferencesUser } from '../session/preferences'
import type { CaptureAnalysis, CaptureCapabilities, DeckSummary, Word } from '../types/api'
import { CaptureDetailSheet, NewCaptureSheet } from './CaptureSheet'
import { WordDetail } from './WordDetail'

const sampleDeck: DeckSummary = {
  id: 1, slug: 'dutch-general', name: 'General Dutch', is_public: true,
  daily_new_limit: 20, hide_article_before_answer: false,
  description: '', total_words: 20, learned_words: 1, mastered_words: 0, is_active: true,
}
const customDeck: DeckSummary = {
  ...sampleDeck, id: 12, slug: 'user-1-work', name: 'Work Dutch', is_public: false, source_type: 'user',
  total_words: 2, learned_words: 0, mastered_words: 0, is_active: false,
}
const capturedDeck: DeckSummary = {
  ...sampleDeck, id: 15, slug: 'user-1-captured', name: 'Captured', is_public: false, source_type: 'user',
  total_words: 1, learned_words: 0, mastered_words: 0, is_active: false,
}

const sampleAnalysis: CaptureAnalysis = {
  category: 'packaging',
  extracted_text: 'Biologisch afbreekbaar\nPlasticvrije doekjes',
  context: '',
  words: [
    {
      lemma: 'doekje', in_words: true, word_id: 21, article: 'het', pos: 'noun',
      en: 'wipe, small cloth', surface_form: 'doekjes', context_sentence: 'Plasticvrije doekjes',
      status: 'new', added_deck_id: null,
    },
    {
      lemma: 'fris', in_words: true, word_id: 22, article: null, pos: 'adj',
      en: 'fresh', surface_form: 'fris', context_sentence: 'Fris en verzorgend',
      status: 'learned', added_deck_id: null,
    },
    {
      lemma: 'kamille', in_words: false, word_id: null, article: 'de', pos: 'noun',
      en: 'chamomile', surface_form: 'kamille', context_sentence: 'Met kamille',
      status: 'new', added_deck_id: null,
    },
  ],
}

const sampleWord: Word = {
  id: 21, lemma: 'doekje', syllables: 'doek·je', variants: [], article: 'het', plural: 'doekjes',
  ipa: '/ˈduk.jə/', pos: 'noun', poses: ['noun'], is_reflexive: false, conjugations: null,
  senses: [{ pos: 'noun', en: 'wipe, small cloth', nl: 'klein stukje stof' }],
  examples: [], collocations: null, derivatives: null, morphology: null, synonyms: null,
  audio_word_url: null, status: 'learned', is_favorite: false, due_at: null, reps: 1, lapses: 0,
}

const capsOn: CaptureCapabilities = { vision_enabled: true, daily_limit: 20, remaining_today: 18 }
const capsOff: CaptureCapabilities = { vision_enabled: false, daily_limit: 20, remaining_today: 0 }

const fetchMock = vi.fn<typeof fetch>()

let clockNow = Date.now()

function jsonReply(body: unknown, status = 200) {
  return Response.json(body, { status })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  clockNow = Date.now()
  setCaptureStoreForTest(new IDBFactory(), () => clockNow)
  setIDBFactoryForTest(null)
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  })
  let urlCount = 0
  const RealURL = globalThis.URL
  vi.stubGlobal('URL', Object.assign(
    function MockURL(input: string | URL, base?: string | URL) {
      return new RealURL(input, base)
    } as unknown as typeof URL,
    RealURL,
    {
      createObjectURL: vi.fn(() => `blob:test-${++urlCount}`),
      revokeObjectURL: vi.fn(),
    },
  ))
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
  setPackStoreUser(null)
  setIDBFactoryForTest(undefined)
  setCaptureStoreForTest()
  setCacheUser(null)
  setExtrasUser(null)
  setPreferencesUser(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('passes the photo selected on the Library hub to the lazy capture view', async () => {
  const file = new File(['raw'], 'sign.png', { type: 'image/png' })
  const compress = vi.spyOn(captureMedia, 'compressCaptureImage').mockResolvedValue(new Blob(['jpeg']))
  vi.spyOn(captureMedia, 'runLocalDutchOcr').mockResolvedValue('Uitrit vrijhouden')
  fetchMock.mockImplementation(async url => String(url).includes('capabilities')
    ? jsonReply(capsOn) : jsonReply({}))
  render(<MemoryRouter initialEntries={['/library']}><LibraryPage userId={1} /></MemoryRouter>)
  const input = screen.getByLabelText('Choose capture photo')
  const pick = vi.spyOn(input, 'click')
  fireEvent.click(screen.getByRole('button', { name: 'Capture' }))
  expect(pick).toHaveBeenCalledOnce()
  expect(fetchMock).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { files: [file] } })
  expect(await screen.findByRole('heading', { name: 'New capture' })).toBeVisible()
  expect(compress.mock.calls[0][0]).toBe(file)
  expect(await screen.findByDisplayValue('Uitrit vrijhouden')).toBeVisible()
})

it('renders local Library Captures gallery with category filter, search, pagination, and cross-user isolation', async () => {
  await saveCapture(1, { ...sampleAnalysis, imageBlob: new Blob(['img'], { type: 'image/jpeg' }), enhanced: false })
  await saveCapture(2, {
    ...sampleAnalysis, category: 'menu', extracted_text: 'Geheim dagmenu',
    imageBlob: new Blob(['other'], { type: 'image/jpeg' }), enhanced: false,
  })
  fetchMock.mockImplementation(async url => {
    const u = String(url)
    if (u.startsWith('/api/captures/capabilities')) return jsonReply(capsOn)
    if (u.startsWith('/api/decks')) return jsonReply({ decks: [sampleDeck] })
    return jsonReply({})
  })

  render(
    <MemoryRouter initialEntries={['/library?view=captures']}>
      <Routes>
        <Route path="/library" element={<LibraryPage userId={1} />} />
      </Routes>
    </MemoryRouter>,
  )

  expect(await screen.findByText(/Plasticvrije doekjes/)).toBeVisible()
  expect(screen.queryByText(/Geheim dagmenu/)).toBeNull()
  expect(screen.getByRole('button', { name: 'New capture' })).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Menu' }))
  expect(await screen.findByText('No matching captures')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Packaging' }))
  expect(await screen.findByText(/Plasticvrije doekjes/)).toBeVisible()

  fireEvent.change(screen.getByLabelText('Search captures'), { target: { value: 'doekjes' } })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  expect(await screen.findByText(/Plasticvrije doekjes/)).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: /Plasticvrije doekjes/ }))
  const dialog = within(await screen.findByRole('dialog'))
  await dialog.findByText('wipe, small cloth')
  expect(URL.createObjectURL).toHaveBeenCalled()
})

it('runs local OCR and matches via POST /api/captures/match, then supports stateless Enhance and offline pack fallback', async () => {
  const compressedBlob = new Blob(['jpeg-bytes'], { type: 'image/jpeg' })
  vi.spyOn(captureMedia, 'compressCaptureImage').mockResolvedValue(compressedBlob)
  vi.spyOn(captureMedia, 'runLocalDutchOcr').mockResolvedValue('Uitrit vrijhouden')

  const onCreated = vi.fn()
  fetchMock.mockImplementation(async (url, init) => {
    const u = String(url)
    if (u === '/api/captures/match' && init?.method === 'POST') {
      return jsonReply({ words: sampleAnalysis.words })
    }
    if (u === '/api/captures/enhance' && init?.method === 'POST') {
      return jsonReply({ ...sampleAnalysis, context: 'Street sign warning.' })
    }
    return jsonReply({})
  })

  const file = new File(['raw'], 'sign.png', { type: 'image/png' })
  const { rerender } = render(
    <NewCaptureSheet userId={1} file={file} capabilities={capsOff} onCreated={onCreated} onClose={vi.fn()} />,
  )

  expect(await screen.findByDisplayValue('Uitrit vrijhouden')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Enhance' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Street sign' }))
  fireEvent.change(screen.getByLabelText('Extracted text'), { target: { value: 'Uitrit vrijhouden aub' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(onCreated).toHaveBeenCalledOnce())
  const saved: LocalCapture = onCreated.mock.calls[0][0]
  expect(saved.category).toBe('street_sign')
  expect(saved.extracted_text).toBe('Uitrit vrijhouden aub')
  expect(saved.enhanced).toBe(false)
  expect(saved.words).toHaveLength(3)
  expect(fetchMock).toHaveBeenCalledWith('/api/captures/match', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ text: 'Uitrit vrijhouden aub' }),
  }))
  expect(await listCaptures(1)).toHaveLength(1)

  const secondFile = new File(['raw2'], 'menu.png', { type: 'image/png' })
  rerender(<NewCaptureSheet userId={1} file={secondFile} capabilities={capsOn} onCreated={onCreated} onClose={vi.fn()} />)
  const enhanceBtn = await screen.findByRole('button', { name: 'Enhance' })
  await waitFor(() => expect(enhanceBtn).toBeEnabled())
  fireEvent.click(enhanceBtn)

  await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(2))
  const enhancedCall = fetchMock.mock.calls.find(([url]) => String(url) === '/api/captures/enhance')!
  const body = enhancedCall[1]?.body as FormData
  expect(body.get('image')).toBeInstanceOf(Blob)
  expect(body.get('category')).toBeNull()
  expect(body.get('extracted_text')).toBeNull()
  expect(onCreated.mock.calls[1][0]).toMatchObject({ enhanced: true, context: 'Street sign warning.' })
})

it('falls back to cached pack words when offline during capture save', async () => {
  vi.spyOn(captureMedia, 'compressCaptureImage').mockResolvedValue(new Blob(['jpeg-bytes'], { type: 'image/jpeg' }))
  vi.spyOn(captureMedia, 'runLocalDutchOcr').mockResolvedValue('Kleine doekjes')
  const packFactory = new IDBFactory()
  setIDBFactoryForTest(packFactory)
  setPackStoreUser(1)
  fetchMock.mockImplementation(async url => {
    const u = String(url)
    if (u.startsWith('/api/packs/manifest')) {
      return jsonReply({
        packs: [{
          deck_id: 1, slug: 'dutch-general', name: 'General Dutch', series: '', level: 'mixed',
          is_public: true, content_version: 1, word_count: 1, pack_url: '/api/decks/1/pack',
        }],
      })
    }
    if (u.startsWith('/api/decks/1/pack')) {
      return jsonReply({
        schema_version: 1, deck_id: 1, slug: 'dutch-general', content_version: 1,
        word_ids: [21], sections: {}, words: [sampleWord],
      })
    }
    return jsonReply({ items: [], next_seq: 0, has_more: false, server_time: '2026-12-17T00:00:00Z' })
  })
  await syncActiveDeckAndProgress(1, { ...sampleDeck, content_version: 1 })
  fetchMock.mockReset()
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const onCreated = vi.fn()
  render(<NewCaptureSheet userId={1} file={new File(['raw'], 'p.png', { type: 'image/png' })}
    capabilities={capsOff} onCreated={onCreated} onClose={vi.fn()} />)
  expect(await screen.findByDisplayValue('Kleine doekjes')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(onCreated).toHaveBeenCalledOnce())
  expect(fetchMock).not.toHaveBeenCalled()
  expect(onCreated.mock.calls[0][0].words).toMatchObject([{ lemma: 'doekje', word_id: 21, surface_form: 'doekjes' }])
  online.mockRestore()
})

it('manages CaptureDetailSheet edit, enhance, private Captured deck saving, partial failure, LookupSheet Escape stacking, and deletion', async () => {
  const initial = await saveCapture(1, {
    ...sampleAnalysis, imageBlob: new Blob(['jpeg'], { type: 'image/jpeg' }), enhanced: false,
  })
  let failSecondAdd = false
  const addCalls: [number, number][] = []
  let decks = [sampleDeck, customDeck]
  fetchMock.mockImplementation(async (url, init) => {
    const u = String(url)
    const method = init?.method ?? 'GET'
    if (u === '/api/decks' && method === 'GET') return jsonReply({ decks })
    if (u === '/api/decks' && method === 'POST') {
      decks = [...decks, capturedDeck]
      return jsonReply(capturedDeck, 201)
    }
    const addMatch = u.match(/^\/api\/decks\/(\d+)\/words$/)
    if (addMatch && method === 'POST') {
      const payload = JSON.parse(String(init?.body))
      addCalls.push([Number(addMatch[1]), payload.word_id])
      if (failSecondAdd && payload.word_id === 22) return jsonReply({}, 500)
      return jsonReply({ added: true, content_version: 2 })
    }
    if (u === '/api/captures/match' && method === 'POST') {
      return jsonReply({ words: sampleAnalysis.words })
    }
    if (u === '/api/captures/enhance' && method === 'POST') {
      return jsonReply({ ...sampleAnalysis, context: 'Product packaging highlighting biodegradable wipes.' })
    }
    if (u.startsWith('/api/lookup')) {
      return jsonReply({
        query: 'kamille', lemma: 'kamille', in_words: false,
        entries: [{ pos: 'noun', article: 'de', ipa: null, senses: ['chamomile'] }],
      })
    }
    return jsonReply({})
  })

  const onDeleted = vi.fn()
  const onClose = vi.fn()
  function Harness() {
    const [capture, setCapture] = useState(initial)
    return (
      <MemoryRouter>
        <CaptureDetailSheet capture={capture} capabilities={capsOn} userId={1}
          onUpdated={setCapture} onDeleted={onDeleted} onClose={onClose} />
      </MemoryRouter>
    )
  }
  render(<Harness />)

  expect(screen.getByRole('checkbox', { name: 'Select doekje' })).toHaveAttribute('aria-checked', 'true')
  expect(screen.getByRole('checkbox', { name: 'Select fris' })).toHaveAttribute('aria-checked', 'false')
  expect(screen.getByRole('button', { name: 'Add 1 word' })).toBeEnabled()

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  fireEvent.change(screen.getByLabelText('Extracted text'), { target: { value: 'Edited text' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Edited text')).toBeVisible()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Enhance' })).toBeEnabled())

  fireEvent.click(screen.getByRole('button', { name: 'Enhance' }))
  expect(await screen.findByText('Product packaging highlighting biodegradable wipes.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'View photo' })).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Add 1 word' }))
  expect(await screen.findByRole('status')).toHaveTextContent('Added to Captured')
  expect(addCalls).toEqual([[15, 21]])
  const storedAfterAdd = (await listCaptures(1))[0]
  expect(storedAfterAdd.words.find(w => w.word_id === 21)?.added_deck_id).toBe(15)

  // Verify partial failure keeps succeeded deck ID locally on another capture
  failSecondAdd = true
  addCalls.length = 0
  const second = await saveCapture(1, {
    ...sampleAnalysis,
    words: sampleAnalysis.words.map(w => w.word_id === 22 ? { ...w, status: 'new' as const } : w),
    imageBlob: new Blob(['jpeg2'], { type: 'image/jpeg' }),
    enhanced: false,
  })
  cleanup()
  function PartialHarness() {
    const [capture, setCapture] = useState(second)
    return (
      <MemoryRouter>
        <CaptureDetailSheet capture={capture} capabilities={capsOn} userId={1}
          onUpdated={setCapture} onDeleted={onDeleted} onClose={onClose} />
      </MemoryRouter>
    )
  }
  render(<PartialHarness />)
  fireEvent.click(screen.getByRole('button', { name: 'Add 2 words' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not add words. Try again.')
  const storedAfterPartial = (await listCaptures(1)).find(c => c.id === second.id)!
  expect(storedAfterPartial.words.find(w => w.word_id === 21)?.added_deck_id).toBe(15)
  expect(storedAfterPartial.words.find(w => w.word_id === 22)?.added_deck_id).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: /kamille/ }))
  const lookupDialog = within((await screen.findByRole('heading', { name: 'Lookup kamille' })).closest('[role="dialog"]')!)
  await lookupDialog.findByText('chamomile')
  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Lookup kamille' })).toBeNull())
  expect(onClose).not.toHaveBeenCalled()

  fireEvent.click(screen.getByLabelText('Delete capture'))
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(second.id))
  expect((await listCaptures(1)).find(c => c.id === second.id)).toBeUndefined()
})

it('omits Photo button from WordDetail', () => {
  render(<WordDetail word={sampleWord} onLookup={vi.fn()} />)
  expect(screen.queryByRole('button', { name: /Photo/i })).toBeNull()
})

it('handles stateless Enhance HTTP errors (403, 413, 429, 503), QuotaExceededError, and OCR abort', async () => {
  const compressedBlob = new Blob(['jpeg-bytes'], { type: 'image/jpeg' })
  vi.spyOn(captureMedia, 'compressCaptureImage').mockResolvedValue(compressedBlob)
  let capturedSignal: AbortSignal | undefined
  let rejectOcr!: (err: unknown) => void
  vi.spyOn(captureMedia, 'runLocalDutchOcr').mockImplementationOnce((_blob, _progress, _loader, signal) => {
    capturedSignal = signal
    return new Promise((_resolve, reject) => {
      rejectOcr = reject
    })
  })

  const file = new File(['raw'], 'large.png', { type: 'image/png' })
  const { unmount } = render(
    <NewCaptureSheet userId={1} file={file} capabilities={capsOff} onCreated={vi.fn()} onClose={vi.fn()} />,
  )
  expect(await screen.findByRole('button', { name: 'Save without text' })).toBeVisible()
  await waitFor(() => expect(capturedSignal).toBeDefined())
  expect(capturedSignal!.aborted).toBe(false)
  unmount()
  expect(capturedSignal!.aborted).toBe(true)
  rejectOcr(new DOMException('Aborted', 'AbortError'))

  const cases: [number, string][] = [
    [403, 'Unavailable in demo mode'],
    [413, 'Photo is too large'],
    [429, 'Daily limit reached'],
    [503, 'Enhance unavailable right now'],
  ]
  for (const [status, message] of cases) {
    vi.spyOn(captureMedia, 'runLocalDutchOcr').mockResolvedValueOnce('')
    fetchMock.mockResolvedValueOnce(jsonReply({}, status))
    render(<NewCaptureSheet userId={1} file={file} capabilities={capsOn} onCreated={vi.fn()} onClose={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Enhance' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    cleanup()
  }

  const quotaFactory = {
    open: () => {
      const req = { onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null } as unknown as IDBOpenDBRequest
      queueMicrotask(() => {
        Object.defineProperty(req, 'error', { value: new DOMException('Quota exceeded', 'QuotaExceededError') })
        req.onerror?.(new Event('error'))
      })
      return req
    },
  } as unknown as IDBFactory
  setCaptureStoreForTest(quotaFactory, () => clockNow)
  vi.spyOn(captureMedia, 'runLocalDutchOcr').mockResolvedValueOnce('')
  render(<NewCaptureSheet userId={1} file={file} capabilities={capsOff} onCreated={vi.fn()} onClose={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Save' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Storage full. Delete old captures to save more.')
})

it('reconciles empty page after category move, refreshes search after edit, and expires items automatically', async () => {
  const createdIds: string[] = []
  for (let i = 0; i < 21; i++) {
    const row = await saveCapture(1, {
      ...sampleAnalysis,
      category: 'packaging',
      extracted_text: i === 0 ? 'Biologisch afbreekbaar' : `Item ${i}`,
      imageBlob: new Blob(['img'], { type: 'image/jpeg' }),
      enhanced: false,
    })
    createdIds.push(row.id)
    clockNow += 1000
  }
  fetchMock.mockImplementation(async url => {
    const u = String(url)
    if (u.startsWith('/api/captures/capabilities')) return jsonReply(capsOn)
    if (u.startsWith('/api/decks')) return jsonReply({ decks: [sampleDeck] })
    if (u === '/api/captures/match') return jsonReply({ words: [] })
    return jsonReply({})
  })

  render(
    <MemoryRouter initialEntries={['/library?view=captures&page=2']}>
      <Routes>
        <Route path="/library" element={<LibraryPage userId={1} />} />
      </Routes>
    </MemoryRouter>,
  )

  fireEvent.click(await screen.findByRole('button', { name: 'Packaging' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
  expect(await screen.findByText('Biologisch afbreekbaar')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: /Biologisch afbreekbaar/ }))
  const dialog = within(await screen.findByRole('dialog'))
  fireEvent.change(dialog.getByLabelText('Category'), { target: { value: 'menu' } })
  expect(await screen.findByText('Item 20')).toBeVisible()
  expect(screen.queryByText('No matching captures')).toBeNull()

  fireEvent.click(dialog.getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  fireEvent.click(screen.getByRole('button', { name: 'All' }))
  fireEvent.change(screen.getByLabelText('Search captures'), { target: { value: 'biologisch' } })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  expect(await screen.findByText('Biologisch afbreekbaar')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: /Biologisch afbreekbaar/ }))
  const searchDialog = within(await screen.findByRole('dialog'))
  fireEvent.click(searchDialog.getByRole('button', { name: 'Edit' }))
  fireEvent.change(searchDialog.getByLabelText('Extracted text'), { target: { value: 'Anders tekst' } })
  fireEvent.click(searchDialog.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('No matching captures')).toBeVisible()
  expect(createdIds).toHaveLength(21)

  // Verify 168-hour expiry hides expired captures on reload
  cleanup()
  clockNow += 168 * 60 * 60 * 1000 + 1
  render(
    <MemoryRouter initialEntries={['/library?view=captures']}>
      <Routes>
        <Route path="/library" element={<LibraryPage userId={1} />} />
      </Routes>
    </MemoryRouter>,
  )
  expect(await screen.findByText('No captures yet')).toBeVisible()
})

it('hides renamed Captured deck from custom deck selector', async () => {
  const renamedCapturedDeck: DeckSummary = { ...capturedDeck, name: 'Saved Captures' }
  const initial = await saveCapture(1, {
    ...sampleAnalysis, imageBlob: new Blob(['jpeg'], { type: 'image/jpeg' }), enhanced: false,
  })
  fetchMock.mockImplementation(async url => {
    const u = String(url)
    if (u.startsWith('/api/decks')) return jsonReply({ decks: [sampleDeck, customDeck, renamedCapturedDeck] })
    return jsonReply({})
  })
  render(
    <MemoryRouter>
      <CaptureDetailSheet capture={initial} capabilities={capsOn} userId={1}
        onUpdated={vi.fn()} onDeleted={vi.fn()} onClose={vi.fn()} />
    </MemoryRouter>,
  )
  await waitFor(() => expect(screen.getByRole('option', { name: 'Work Dutch' })).toBeInTheDocument())
  expect(screen.queryByRole('option', { name: 'Saved Captures' })).toBeNull()
})

it('shows seeded Demo notes without note or deck write controls', () => {
  setWordNoteLocal(sampleWord.id, 'Seeded note')
  render(<DemoModeProvider value><WordDetail word={sampleWord} onLookup={vi.fn()} onAddToDeck={vi.fn()} /></DemoModeProvider>)
  expect(screen.getByText('Seeded note')).toBeVisible()
  expect(screen.queryByRole('button', { name: /Add to deck|Edit|Add note/ })).toBeNull()
})

it('keeps local Demo capture editing without cloud or deck actions', async () => {
  const capture = await saveCapture(1, {
    ...sampleAnalysis, imageBlob: new Blob(['jpeg'], { type: 'image/jpeg' }), enhanced: false,
  })
  fetchMock.mockImplementation(async () => jsonReply({ decks: [sampleDeck] }))
  render(
    <MemoryRouter>
      <DemoModeProvider value>
        <CaptureDetailSheet capture={capture} capabilities={capsOn} userId={1}
          onUpdated={vi.fn()} onDeleted={vi.fn()} onClose={vi.fn()} />
      </DemoModeProvider>
    </MemoryRouter>,
  )
  expect(await screen.findByRole('button', { name: 'Edit' })).toBeVisible()
  expect(screen.getByLabelText('Delete capture')).toBeVisible()
  expect(screen.queryByLabelText('Target deck')).toBeNull()
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.queryByRole('button', { name: /Enhance|Add .*word/ })).toBeNull()
})
