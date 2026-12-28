import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { clearToken, setToken } from './api/client.ts'
import { studioAudio } from './audio/player.ts'
import {
  listBooksForUser,
  resetMemoryBooksForTest,
  saveBookForUser,
} from './storage/booksDb.ts'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeJwt(payload: object): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = btoa(JSON.stringify(payload))
  return `${header}.${body}.sig`
}

const NEWS_ITEM = {
  id: 1,
  source: 'nos_news',
  external_id: 'nos-1',
  channel: 'binnenland',
  title: 'Kabinet neemt nieuwe maatregelen',
  url: 'https://nos.nl/artikel/1',
  published_at: '2026-12-27T10:00:00Z',
  duration_sec: null,
  youtube_id: null,
  summary: null,
  progress: { status: 'unread', progress_sec: 0, scroll_ratio: 0 },
}

const WATCH_ITEM = {
  id: 2,
  source: 'nos_mt',
  external_id: 'yt-2',
  channel: 'makkelijke_taal',
  title: 'Journaal van 27 december',
  url: 'https://www.youtube.com/watch?v=abc123',
  published_at: '2026-12-27T17:00:00Z',
  duration_sec: 540,
  youtube_id: 'abc123',
  summary: null,
  progress: { status: 'unread', progress_sec: 0, scroll_ratio: 0 },
}

const UNSAVED_YT_ITEM = {
  id: 3,
  source: 'nos_mt',
  external_id: 'yt-custom',
  channel: 'Unsaved',
  title: 'Nederlands leren met video',
  url: 'https://www.youtube.com/watch?v=custom99',
  published_at: '2026-12-28T12:00:00Z',
  duration_sec: 320,
  youtube_id: 'custom99',
  summary: null,
  progress: { status: 'unread', progress_sec: 0, scroll_ratio: 0 },
}

function setupMockFetch(options: { demoResetOnce?: boolean; demoEnabled?: boolean } = {}) {
  let didReset = false
  const calls: { url: string; method: string; body?: unknown }[] = []

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method || 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, method, body })

    if (url === '/api/health') {
      return jsonResponse({
        status: 'ok',
        db: 'ok',
        allow_registration: true,
        demo_enabled: options.demoEnabled ?? false,
      })
    }
    if (url === '/api/auth/demo' && method === 'POST') {
      return jsonResponse({
        token: makeJwt({ sub: 2, is_demo: true }),
        user: { id: 2, email: 'demo@thoth.local', is_demo: true },
        reset: true,
      })
    }
    if (options.demoResetOnce && !didReset && url === '/api/preferences') {
      didReset = true
      return jsonResponse({ error: 'demo_session_reset' }, 401)
    }
    if (url === '/api/preferences') {
      return jsonResponse({
        language: 'en',
        auto_play: false,
        article_colors: true,
        syllable_breaks: true,
        review_batch_size: 20,
      })
    }
    if (url === '/api/studio/vocab-highlights') {
      return jsonResponse({
        items: {
          maatregel: { word_id: 10, status: 'learned', lapses: 2, is_favorite: false },
          regering: { word_id: 11, status: 'learned', lapses: 0, is_favorite: false },
        },
      })
    }
    if (url === '/api/decks') {
      return jsonResponse({
        decks: [
          { id: 1, name: 'Public B1', is_public: true },
          { id: 5, name: 'My Custom', is_public: false },
        ],
      })
    }
    if (url.startsWith('/api/studio/items?')) {
      const isWatch = url.includes('source=nos_mt')
      return jsonResponse({
        items: [isWatch ? WATCH_ITEM : NEWS_ITEM],
        next_cursor: null,
      })
    }
    if (url === '/api/studio/items/1/content') {
      return jsonResponse({
        item: NEWS_ITEM,
        paragraphs: [
          {
            type: 'paragraph',
            text: 'De regering neemt nieuwe maatregelen. Gemeenten trekken geld uit.',
          },
        ],
        youtube_id: null,
        transcript_available: false,
        cues: [],
      })
    }
    if (url === '/api/studio/items/2/content') {
      return jsonResponse({
        item: WATCH_ITEM,
        paragraphs: [],
        youtube_id: 'abc123',
        transcript_available: true,
        cues: [
          { start_ms: 18000, duration_ms: 5000, text: 'Goedenavond, welkom bij het journaal.' },
          { start_ms: 24000, duration_ms: 5000, text: 'Het weer wordt morgen rustiger.' },
        ],
      })
    }
    if (url === '/api/studio/fetch-url' && method === 'POST') {
      return jsonResponse({
        item: UNSAVED_YT_ITEM,
        paragraphs: [],
        youtube_id: 'custom99',
        transcript_available: true,
        cues: [{ start_ms: 1000, duration_ms: 4000, text: 'Welkom bij deze video.' }],
      })
    }
    if (url.startsWith('/api/lookup?')) {
      if (url.includes('word=trekken')) {
        return jsonResponse({
          query: 'trekken',
          lemma: 'uittrekken',
          syllables: 'uit·trek·ken',
          in_words: false,
          ipa: '/ˈœyt.trɛ.kən/',
          pos: 'verb',
          separable: 'sep',
          auxiliary: 'hebben',
          conjugation: {
            present_sg: 'trekt uit',
            past_sg: 'trok uit',
            past_pl: 'trokken uit',
            past_part: 'uitgetrokken',
          },
          senses: [{ pos: 'verb', en: 'to allocate, to take off', zh: '拨出；脱下' }],
          related_lemmas: [{ lemma: 'trekken', pos: 'verb', separable: 'insep' }],
        })
      }
      return jsonResponse({
        query: 'maatregelen',
        lemma: 'maatregel',
        syllables: 'maat·re·gel',
        in_words: false,
        article: 'de',
        plural: 'maatregelen',
        ipa: '/ˈmaːt.reː.ɣəl/',
        pos: 'noun',
        senses: [{ pos: 'noun', en: 'measure, step', zh: '措施' }],
      })
    }
    if (url === '/api/words/promote' && method === 'POST') {
      return jsonResponse(
        {
          word: {
            id: 50,
            lemma: 'maatregel',
            article: 'de',
            ipa: '/ˈmaːt.reː.ɣəl/',
            pos: 'noun',
            source: 'promoted',
            en: 'measure, step',
            zh: '措施',
          },
          deck_id: 9,
          deck_name: 'Studio',
          created: true,
          added_to_deck: true,
        },
        201,
      )
    }
    if (url === '/api/sentences' && method === 'POST') {
      return jsonResponse({
        id: 77,
        nl: body?.nl ?? '',
        source_type: 'studio',
      })
    }
    return jsonResponse({}, 404)
  })

  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, calls }
}

describe('Thoth Studio Polyglot Instrument App', () => {
  beforeEach(() => {
    localStorage.clear()
    clearToken()
    resetMemoryBooksForTest()
    window.history.replaceState(null, '', '/studio/')
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1440 })
  })

  afterEach(() => {
    studioAudio.stop()
    vi.restoreAllMocks()
  })

  it('renders split desktop Login with Dutch motto, interactive taal gloss, Back to Thoth, and no section links', async () => {
    setupMockFetch({ demoEnabled: false })

    render(<App />)

    expect(await screen.findByText('Sign in to Thoth Studio')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'taal' })).toBeInTheDocument()
    expect(screen.getByText('language')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Back to Thoth/i })).toHaveAttribute('href', '/')
    expect(screen.queryByRole('button', { name: 'News' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Watch' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Books' })).not.toBeInTheDocument()
  })

  it('removes desktop-only gate on 390px mobile and renders 3-item bottom tab bar + bottom-sheet Inspector', async () => {
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 390 })
    setToken(makeJwt({ sub: 1, is_demo: false }))
    setupMockFetch()

    render(<App />)

    expect(screen.queryByText('Desktop screen recommended')).not.toBeInTheDocument()
    expect(await screen.findByText('Kabinet neemt nieuwe maatregelen')).toBeInTheDocument()

    // Mobile News list uses All sections + All months
    expect(screen.getByLabelText('All sections')).toBeInTheDocument()
    expect(screen.getByLabelText('All months')).toBeInTheDocument()

    // Fixed 3-item bottom tab bar (News, Watch, Books — no Vocabulary)
    expect(screen.getByRole('button', { name: 'News' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Watch' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Books' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Vocabulary/i })).not.toBeInTheDocument()

    // Tap article -> opens reader -> tap word -> opens mobile bottom-sheet Inspector
    fireEvent.click(screen.getByText('Kabinet neemt nieuwe maatregelen'))
    const wordEl = await screen.findByText('maatregelen')
    fireEvent.click(wordEl)
    expect(await screen.findByText('measure, step')).toBeInTheDocument()
    expect(screen.getByLabelText('Close')).toBeInTheDocument()
  })

  it('supports News Play audio with auto-pause on word click and zero middle-dot metadata', async () => {
    setToken(makeJwt({ sub: 1, is_demo: false }))
    setupMockFetch()
    const playSpy = vi.spyOn(studioAudio, 'play').mockResolvedValue(undefined)
    const stopSpy = vi.spyOn(studioAudio, 'stop')

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'Kabinet neemt nieuwe maatregelen' })).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\s·\s/)

    // Utility bar has Play audio (not Paste URL)
    const playBtn = screen.getByRole('button', { name: 'Play audio' })
    fireEvent.click(playBtn)

    expect(screen.getByRole('button', { name: 'Pause audio' })).toBeInTheDocument()
    expect(playSpy).toHaveBeenCalledWith(null, { text: 'De regering neemt nieuwe maatregelen.' })

    // Clicking a Dutch word during playback immediately pauses and inspects
    fireEvent.click(screen.getByText('maatregelen'))
    expect(stopSpy).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Play audio' })).toBeInTheDocument()
    expect(await screen.findByText('maat·re·gel')).toBeInTheDocument()
  })

  it('renders POS-aware collapsible Inspector with Inspect | Saved tabs, noun & separable verb layouts, and Save word with sentence', async () => {
    setToken(makeJwt({ sub: 1, is_demo: false }))
    setupMockFetch()

    render(<App />)

    // Only Inspect and Saved tabs (no Vocab)
    expect(await screen.findByRole('tab', { name: 'Inspect' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Saved' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /Vocab/i })).not.toBeInTheDocument()

    // Click noun -> plural without Form of, Save word with sentence, inline speaker with no bottom Listen/Save
    fireEvent.click(await screen.findByText('maatregelen'))
    expect(await screen.findByText('maat·re·gel')).toBeInTheDocument()
    expect(screen.getByText('Save word with sentence')).toBeInTheDocument()
    expect(screen.queryByText('Form of')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Listen' })).toBeInTheDocument()

    // Click separable verb -> sep. + hebben + 2x2 conjugation + Also chip
    fireEvent.click(screen.getByText('trekken'))
    expect(await screen.findByText('uit·trek·ken')).toBeInTheDocument()
    expect(screen.getByText('sep.')).toBeInTheDocument()
    expect(screen.getByText('hebben')).toBeInTheDocument()
    expect(screen.getByText('Conjugation')).toBeInTheDocument()
    expect(screen.getByText('uitgetrokken')).toBeInTheDocument()
    expect(screen.getByText('Also')).toBeInTheDocument()
  })

  it('supports Watch All channels/All months filters, paperclip YouTube URL import into Unsaved, below-video strip, and Web Fullscreen', async () => {
    setToken(makeJwt({ sub: 1, is_demo: false }))
    const { calls } = setupMockFetch()
    Element.prototype.scrollIntoView = vi.fn()

    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: 'Watch' }))
    expect(await screen.findByRole('heading', { name: 'Journaal van 27 december' })).toBeInTheDocument()
    expect(window.location.search).toContain('mode=watch')

    // Filters + below-video control strip
    expect(screen.getByLabelText('All channels')).toBeInTheDocument()
    expect(screen.getByLabelText('All months')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Local' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'CC' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Auto-pause' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Playback speed' })).toHaveTextContent('0.85×')

    // Paperclip YouTube URL import -> Unsaved channel
    fireEvent.click(screen.getByRole('button', { name: 'Paste URL' }))
    const urlInput = screen.getByPlaceholderText('https://youtube.com/watch?v=...')
    fireEvent.change(urlInput, { target: { value: 'https://www.youtube.com/watch?v=custom99' } })
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))

    expect(await screen.findByRole('heading', { name: 'Nederlands leren met video' })).toBeInTheDocument()
    expect(calls.some(c => c.url === '/api/studio/fetch-url' && c.method === 'POST')).toBe(true)

    // Web Fullscreen toggle and Escape exit
    fireEvent.click(screen.getByRole('button', { name: 'Web fullscreen' }))
    expect(screen.getAllByRole('button', { name: 'Exit fullscreen' }).length).toBeGreaterThan(0)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Web fullscreen' })).toBeInTheDocument()
  })

  it('clears Demo user local Books partition and retries demo login on demo_session_reset', async () => {
    setToken(makeJwt({ sub: 2, is_demo: true }))
    await saveBookForUser('2', {
      id: 'demo-book-1',
      kind: 'txt',
      title: 'Demo Note',
      createdAt: '2026-12-28T00:00:00Z',
      updatedAt: '2026-12-28T00:00:00Z',
      chapters: [{ id: 'ch-1', title: 'Demo Note', paragraphs: ['Hallo wereld.'] }],
      chapterIndex: 0,
      bookmarks: [],
      progressRatio: 0,
    })

    const { calls } = setupMockFetch({ demoResetOnce: true })

    render(<App />)

    await waitFor(() => {
      expect(calls.filter(c => c.url === '/api/auth/demo' && c.method === 'POST')).toHaveLength(1)
    })
    expect(await listBooksForUser('2')).toHaveLength(0)
  })
})
