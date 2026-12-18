import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setToken } from '../api/client'
import { audioPlayer } from '../audio/player'
import { DecksPage } from '../pages/DecksPage'
import { setCacheUser } from '../session/cache'
import * as captureMedia from '../session/captureMedia'
import { setExtrasUser } from '../session/extrasStore'
import { setPreferencesUser } from '../session/preferences'
import type { CaptureCapabilities, CaptureDetail, DeckSummary, Word } from '../types/api'
import { CaptureDetailSheet, NewCaptureSheet } from './CaptureSheet'
import { WordDetail } from './WordDetail'
import { WordPhotoSheet } from './WordPhotoSheet'

const sampleDeck: DeckSummary = {
  id: 1, slug: 'dutch-general', name: 'General Dutch', is_public: true,
  daily_new_limit: 20, daily_review_limit: 100, hide_article_before_answer: false,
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

const sampleDetail: CaptureDetail = {
  id: 7,
  category: 'packaging',
  extracted_text: 'Biologisch afbreekbaar\nPlasticvrije doekjes',
  context: '',
  enhanced: false,
  image_url: '/api/captures/7/image',
  created_at: '2026-12-17T12:00:00Z',
  updated_at: '2026-12-17T12:00:00Z',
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

function jsonReply(body: unknown, status = 200) {
  return Response.json(body, { status })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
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
  setCacheUser(null)
  setExtrasUser(null)
  setPreferencesUser(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('renders Content Captures gallery, filters by category and search, and opens detail without affecting Words tab', async () => {
  fetchMock.mockImplementation(async url => {
    const u = String(url)
    if (u.startsWith('/api/captures/capabilities')) return jsonReply(capsOn)
    if (u.startsWith('/api/captures/7/image')) return new Response(new Blob(['img'], { type: 'image/jpeg' }), { status: 200 })
    if (u.startsWith('/api/captures/7')) return jsonReply(sampleDetail)
    if (u.startsWith('/api/captures')) {
      return jsonReply({
        items: [{
          id: 7, category: 'packaging', excerpt: 'Plasticvrije doekjes', word_count: 3, added_count: 0,
          enhanced: false, image_url: '/api/captures/7/image', created_at: '2026-12-17T12:00:00Z',
        }],
        total: 1, page: 1, limit: 20,
      })
    }
    if (u.startsWith('/api/decks')) return jsonReply({ decks: [sampleDeck] })
    return jsonReply({})
  })

  render(
    <MemoryRouter initialEntries={['/decks?view=captures']}>
      <Routes>
        <Route path="/decks" element={<DecksPage userId={1} />} />
      </Routes>
    </MemoryRouter>,
  )

  expect(await screen.findByText('Plasticvrije doekjes')).toBeVisible()
  expect(screen.getByRole('button', { name: 'New capture' })).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Packaging' }))
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('category=packaging'))).toBe(true))

  fireEvent.change(screen.getByLabelText('Search captures'), { target: { value: 'doekjes' } })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('q=doekjes'))).toBe(true))

  fireEvent.click(screen.getByRole('button', { name: /Plasticvrije doekjes/ }))
  const dialog = within(await screen.findByRole('dialog'))
  await dialog.findByText('wipe, small cloth')
})

it('runs local compression and Dutch OCR in NewCaptureSheet and respects optional Vision capabilities', async () => {
  const compressedBlob = new Blob(['jpeg-bytes'], { type: 'image/jpeg' })
  vi.spyOn(captureMedia, 'compressCaptureImage').mockResolvedValue(compressedBlob)
  vi.spyOn(captureMedia, 'runLocalDutchOcr').mockResolvedValue('Uitrit vrijhouden')

  const onCreated = vi.fn()
  fetchMock.mockResolvedValueOnce(jsonReply(sampleDetail, 201))

  const file = new File(['raw'], 'sign.png', { type: 'image/png' })
  const { rerender } = render(
    <NewCaptureSheet file={file} capabilities={capsOff} onCreated={onCreated} onClose={vi.fn()} />,
  )

  expect(await screen.findByDisplayValue('Uitrit vrijhouden')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Enhance' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Street sign' }))
  fireEvent.change(screen.getByLabelText('Extracted text'), { target: { value: 'Uitrit vrijhouden aub' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleDetail))
  const [, init] = fetchMock.mock.calls[0]
  const body = init?.body as FormData
  expect(body.get('extracted_text')).toBe('Uitrit vrijhouden aub')
  expect(body.get('category')).toBe('street_sign')
  expect(body.get('enhance')).toBeNull()

  const secondFile = new File(['raw2'], 'menu.png', { type: 'image/png' })
  rerender(<NewCaptureSheet file={secondFile} capabilities={capsOn} onCreated={onCreated} onClose={vi.fn()} />)
  expect(await screen.findByRole('button', { name: 'Enhance' })).toBeVisible()
})

it('manages CaptureDetailSheet edit, enhance, private deck commit, LookupSheet Escape stacking, and deletion', async () => {
  const updatedDetail: CaptureDetail = {
    ...sampleDetail,
    enhanced: true,
    context: 'Product packaging highlighting biodegradable wipes.',
    updated_at: '2026-12-17T12:05:00Z',
  }
  const committedDetail: CaptureDetail = {
    ...updatedDetail,
    updated_at: '2026-12-17T12:06:00Z',
    words: updatedDetail.words.map(w => w.word_id === 21 ? { ...w, added_deck_id: 15 } : w),
  }

  fetchMock.mockImplementation(async (url, init) => {
    const u = String(url)
    const method = init?.method ?? 'GET'
    if (u.startsWith('/api/decks')) return jsonReply({ decks: [sampleDeck, customDeck, capturedDeck] })
    if (u.startsWith('/api/captures/7/image')) return new Response(new Blob(['img'], { type: 'image/jpeg' }), { status: 200 })
    if (u.startsWith('/api/captures/7/enhance') && method === 'POST') return jsonReply(updatedDetail)
    if (u.startsWith('/api/captures/7/commit') && method === 'POST') {
      return jsonReply({ deck_id: 15, deck_name: 'Captured', added_count: 1, content_version: 2, capture: committedDetail })
    }
    if (u.startsWith('/api/captures/7') && method === 'PATCH') {
      return jsonReply({ ...sampleDetail, extracted_text: 'Edited text', updated_at: '2026-12-17T12:01:00Z' })
    }
    if (u.startsWith('/api/captures/7') && method === 'DELETE') return jsonReply({ deleted: true })
    if (u.startsWith('/api/lookup')) {
      return jsonReply({
        query: 'kamille', lemma: 'kamille', in_words: false,
        entries: [{ pos: 'noun', article: 'de', ipa: null, senses: ['chamomile'] }],
      })
    }
    return jsonReply({})
  })

  const onUpdated = vi.fn()
  const onDeleted = vi.fn()
  const onClose = vi.fn()
  const { rerender } = render(
    <MemoryRouter>
      <CaptureDetailSheet capture={sampleDetail} capabilities={capsOn} userId={1}
        onUpdated={onUpdated} onDeleted={onDeleted} onClose={onClose} />
    </MemoryRouter>,
  )

  expect(screen.getByRole('checkbox', { name: 'Select doekje' })).toHaveAttribute('aria-checked', 'true')
  expect(screen.getByRole('checkbox', { name: 'Select fris' })).toHaveAttribute('aria-checked', 'false')
  expect(screen.getByRole('button', { name: 'Add 1 word' })).toBeEnabled()

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  fireEvent.change(screen.getByLabelText('Extracted text'), { target: { value: 'Edited text' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ extracted_text: 'Edited text' })))

  fireEvent.click(screen.getByRole('button', { name: 'Enhance' }))
  await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(updatedDetail))
  rerender(
    <MemoryRouter>
      <CaptureDetailSheet capture={updatedDetail} capabilities={capsOn} userId={1}
        onUpdated={onUpdated} onDeleted={onDeleted} onClose={onClose} />
    </MemoryRouter>,
  )
  expect(screen.getByText('Product packaging highlighting biodegradable wipes.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'View photo' })).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Add 1 word' }))
  await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(committedDetail))
  expect(screen.getByRole('status')).toHaveTextContent('Added to Captured')
  const commitCall = fetchMock.mock.calls.find(([url]) => String(url) === '/api/captures/7/commit')!
  expect(JSON.parse(String(commitCall[1]?.body))).toEqual({ word_ids: [21] })

  fireEvent.click(screen.getByRole('button', { name: /kamille/ }))
  const lookupDialog = within((await screen.findByRole('heading', { name: 'Lookup kamille' })).closest('[role="dialog"]')!)
  await lookupDialog.findByText('chamomile')
  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Lookup kamille' })).toBeNull())
  expect(onClose).not.toHaveBeenCalled()

  fireEvent.click(screen.getByLabelText('Delete capture'))
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(7))
})

it('opens WordPhotoSheet lazily from WordDetail Photo pill and renders empty state', async () => {
  const onShowPhoto = vi.fn()
  render(<WordDetail word={sampleWord} onLookup={vi.fn()} onShowPhoto={onShowPhoto} />)
  expect(fetchMock).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Photo context' }))
  expect(onShowPhoto).toHaveBeenCalledOnce()

  fetchMock.mockImplementation(async url => {
    const u = String(url)
    if (u === '/api/words/21/captures') {
      return jsonReply({
        items: [{
          capture_id: 7, category: 'packaging', surface_form: 'doekjes',
          context_sentence: 'Plasticvrije doekjes', image_url: '/api/captures/7/image',
          created_at: '2026-12-17T12:00:00Z',
        }],
      })
    }
    if (u === '/api/captures/7/image') return new Response(new Blob(['img'], { type: 'image/jpeg' }), { status: 200 })
    return jsonReply({})
  })

  const onClose = vi.fn()
  const { unmount } = render(<WordPhotoSheet word={sampleWord} onClose={onClose} />)
  expect(await screen.findByText('doekjes')).toBeVisible()
  expect(screen.getByText('Packaging')).toBeVisible()
  expect(await screen.findByRole('img', { name: 'doekjes' })).toBeVisible()
  unmount()

  fetchMock.mockResolvedValueOnce(jsonReply({ items: [] }))
  render(<WordPhotoSheet word={sampleWord} onClose={onClose} />)
  expect(await screen.findByText('No saved photos for this word')).toBeVisible()
})

it('handles OCR abort/failure, 413/409 errors, filter failure recovery, category eviction, and file cleanup on tab switch', async () => {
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
    <NewCaptureSheet file={file} capabilities={capsOff} onCreated={vi.fn()} onClose={vi.fn()} />,
  )

  expect(await screen.findByRole('button', { name: 'Save without text' })).toBeVisible()
  await waitFor(() => expect(capturedSignal).toBeDefined())
  expect(capturedSignal!.aborted).toBe(false)
  unmount()
  expect(capturedSignal!.aborted).toBe(true)
  rejectOcr(new DOMException('Aborted', 'AbortError'))

  vi.spyOn(captureMedia, 'runLocalDutchOcr').mockRejectedValueOnce(new Error('offline cdn'))
  fetchMock.mockResolvedValueOnce(jsonReply({}, 413))
  render(<NewCaptureSheet file={file} capabilities={capsOff} onCreated={vi.fn()} onClose={vi.fn()} />)
  expect(await screen.findByText('Could not read text')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Save' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Photo is too large')
  cleanup()

  const renamedCapturedDeck: DeckSummary = { ...capturedDeck, name: 'Saved Captures' }
  fetchMock.mockImplementation(async (url, init) => {
    const u = String(url)
    const method = init?.method ?? 'GET'
    if (u.startsWith('/api/decks')) return jsonReply({ decks: [sampleDeck, customDeck, renamedCapturedDeck] })
    if (u.startsWith('/api/captures/7/image')) return new Response(new Blob(['img'], { type: 'image/jpeg' }), { status: 200 })
    if (u.startsWith('/api/captures/7/enhance') && method === 'POST') return jsonReply({}, 409)
    return jsonReply({})
  })
  render(
    <MemoryRouter>
      <CaptureDetailSheet capture={sampleDetail} capabilities={capsOn} userId={1}
        onUpdated={vi.fn()} onDeleted={vi.fn()} onClose={vi.fn()} />
    </MemoryRouter>,
  )
  await waitFor(() => expect(screen.getByRole('option', { name: 'Work Dutch' })).toBeInTheDocument())
  expect(screen.queryByRole('option', { name: 'Saved Captures' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  expect(screen.getByLabelText('Extracted text')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Enhance' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Capture changed. Reopen to refresh.')
  cleanup()

  fetchMock.mockImplementation(async url => {
    const u = String(url)
    if (u.startsWith('/api/captures/capabilities')) return jsonReply(capsOn)
    if (u.startsWith('/api/captures/7/image')) return new Response(new Blob(['img'], { type: 'image/jpeg' }), { status: 200 })
    if (u.startsWith('/api/captures') && u.includes('category=menu')) return jsonReply({}, 500)
    if (u.startsWith('/api/captures')) {
      return jsonReply({
        items: [{
          id: 7, category: 'packaging', excerpt: 'Plasticvrije doekjes', word_count: 3, added_count: 0,
          enhanced: false, image_url: '/api/captures/7/image', created_at: '2026-12-17T12:00:00Z',
        }],
        total: 1, page: 1, limit: 20,
      })
    }
    if (u.startsWith('/api/words')) return jsonReply({ items: [], total: 0, page: 1, limit: 20 })
    return jsonReply({})
  })
  render(
    <MemoryRouter initialEntries={['/decks?view=captures']}>
      <Routes>
        <Route path="/decks" element={<DecksPage userId={1} />} />
      </Routes>
    </MemoryRouter>,
  )
  expect(await screen.findByText('Plasticvrije doekjes')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Menu' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load')
  expect(screen.queryByText('Plasticvrije doekjes')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'All' }))
  expect(await screen.findByText('Plasticvrije doekjes')).toBeVisible()

  const input = screen.getByLabelText('Choose capture photo') as HTMLInputElement
  fireEvent.change(input, { target: { files: [file] } })
  expect(await screen.findByRole('heading', { name: 'New capture' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Words' }))
  await screen.findByText('No favorite words yet')
  fireEvent.click(screen.getByRole('button', { name: 'Captures' }))
  await screen.findByText('Plasticvrije doekjes')
  expect(screen.queryByRole('heading', { name: 'New capture' })).toBeNull()
})
