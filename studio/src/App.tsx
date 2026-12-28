import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ApiError,
  clearToken,
  fetchStudioUrl,
  getDecks,
  getHealth,
  getPreferences,
  getStoredLanguage,
  getStudioItemContent,
  getToken,
  getVocabHighlights,
  listStudioItems,
  loginDemo,
  lookupWord,
  onUnauthorized,
  promoteWord,
  saveSentence,
  setStoredLanguage,
  setToken,
  updatePreferences,
  updateStudioProgress,
} from './api/client.ts'
import { studioAudio } from './audio/player.ts'
import { AudioReader } from './components/AudioReader.tsx'
import { LoginScreen } from './components/AuthGate.tsx'
import { BookImport } from './components/BookImport.tsx'
import { BooksShelf } from './components/BooksShelf.tsx'
import { EpubReader } from './components/EpubReader.tsx'
import { FeedRail } from './components/FeedRail.tsx'
import { Inspector } from './components/Inspector.tsx'
import { NewsReader } from './components/NewsReader.tsx'
import { MobileTabBar, TopBar } from './components/TopBar.tsx'
import { WatchPlayer } from './components/WatchPlayer.tsx'
import { pickMeaning, t } from './i18n.ts'
import {
  clearBooksForUser,
  deleteBookForUser,
  listBooksForUser,
  updateBookProgress,
} from './storage/booksDb.ts'
import type {
  AuthUser,
  DeckSummary,
  Language,
  LocalBookRecord,
  LookupResult,
  SavedWordItem,
  StatusFilter,
  StudioContentResponse,
  StudioMediaItem,
  StudioMode,
  SubtitleCue,
  VocabHighlight,
} from './types.ts'
import { getUserIdFromToken, isDemoToken } from './utils/jwt.ts'
import { normalizeToken, segmentDutchSentences } from './utils/segmenter.ts'

const SEPARABLE_PREFIXES = [
  'terug', 'binnen', 'buiten', 'samen', 'onder', 'over', 'door', 'voor', 'open', 'dicht',
  'uit', 'aan', 'mee', 'weg', 'toe', 'bij', 'neer', 'op', 'af', 'in', 'na', 'om',
]

function extractSeparablePrefix(lookup: LookupResult | null): string | null {
  if (!lookup || (lookup.separable || '').toLowerCase() !== 'sep' || !lookup.lemma) return null
  const lemma = lookup.lemma.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  for (const prefix of SEPARABLE_PREFIXES) {
    if (lemma.startsWith(prefix) && lemma.length > prefix.length + 2) {
      return prefix
    }
  }
  return null
}

function readModeFromUrl(): StudioMode {
  try {
    const params = new URLSearchParams(window.location.search)
    const m = params.get('mode')
    if (m === 'watch' || m === 'books') return m
    return 'news'
  } catch {
    return 'news'
  }
}

function writeModeToUrl(mode: StudioMode) {
  try {
    const url = new URL(window.location.href)
    url.searchParams.set('mode', mode)
    window.history.replaceState(null, '', url.toString())
  } catch {
    // ignore history errors
  }
}

function isYouTubeUrl(url: string): boolean {
  return /(?:youtube\.com|youtu\.be)/i.test(url)
}

export default function App() {
  const [viewportWidth, setViewportWidth] = useState(
    () => (typeof window !== 'undefined' ? window.innerWidth : 1440),
  )
  const isMobile = viewportWidth < 1024
  const isCompact = viewportWidth >= 1024 && viewportWidth < 1280

  const [lang, setLang] = useState<Language>(() => getStoredLanguage())
  const langRef = useRef(lang)
  langRef.current = lang
  const [mode, setMode] = useState<StudioMode>(() => readModeFromUrl())
  const [railCollapsed, setRailCollapsed] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 1024 && window.innerWidth < 1280,
  )
  const [mobileView, setMobileView] = useState<'list' | 'detail'>('list')
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false)
  const [hoverGloss] = useState(false)

  const [demoEnabled, setDemoEnabled] = useState(false)
  const [token, setTokenState] = useState<string | null>(() => getToken())
  const [isDemo, setIsDemo] = useState<boolean>(() => isDemoToken(getToken()))
  const [booting, setBooting] = useState(true)
  const demoRetryRef = useRef(false)
  const userId = useMemo(() => getUserIdFromToken(token), [token])
  const userIdRef = useRef(userId)
  userIdRef.current = userId

  // Left rail state (News & Watch)
  const [queryInput, setQueryInput] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [channel, setChannel] = useState('')
  const [month, setMonth] = useState('')
  const [items, setItems] = useState<StudioMediaItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [listLoading, setListLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)

  // Active media & content
  const [activeItemId, setActiveItemId] = useState<number | null>(null)
  const [content, setContent] = useState<StudioContentResponse | null>(null)
  const [contentLoading, setContentLoading] = useState(false)
  const [contentError, setContentError] = useState<string | null>(null)
  const [savingDone, setSavingDone] = useState(false)

  // Books local library state
  const [books, setBooks] = useState<LocalBookRecord[]>([])
  const [booksLoading, setBooksLoading] = useState(false)
  const [booksView, setBooksView] = useState<'shelf' | 'import' | 'reader'>('shelf')
  const [activeBookId, setActiveBookId] = useState<string | null>(null)

  // Reader & Inspector state
  const [selectedSurface, setSelectedSurface] = useState('')
  const [selectedWordKey, setSelectedWordKey] = useState('')
  const [selectedSentence, setSelectedSentence] = useState('')
  const [lookup, setLookup] = useState<LookupResult | null>(null)
  const [lookupLoading, setLookupLoading] = useState(false)

  // Vocab highlights, lemma map, lookup cache
  const [highlights, setHighlights] = useState<Record<string, VocabHighlight>>({})
  const [lemmaMap, setLemmaMap] = useState<Record<string, string>>({})
  const lookupCacheRef = useRef<Map<string, LookupResult>>(new Map())

  // Decks, promote & saved words
  const [privateDecks, setPrivateDecks] = useState<DeckSummary[]>([])
  const [selectedDeckId, setSelectedDeckId] = useState<number | null>(null)
  const [includeSentence, setIncludeSentence] = useState(true)
  const [promotedLemmas, setPromotedLemmas] = useState<Set<string>>(() => new Set())
  const [savedWords, setSavedWords] = useState<SavedWordItem[]>([])
  const [promoting, setPromoting] = useState(false)
  const [promoteError, setPromoteError] = useState<string | null>(null)

  // Audio playback & continuous sentence reading state
  const [playingAudio, setPlayingAudio] = useState(false)
  const [readingAudio, setReadingAudio] = useState(false)
  const readingSessionRef = useRef<{ active: boolean; sentences: string[]; index: number }>({
    active: false,
    sentences: [],
    index: 0,
  })
  const prevAudioStatusRef = useRef<string>('idle')

  const activeBook = useMemo(
    () => books.find(b => b.id === activeBookId) ?? null,
    [books, activeBookId],
  )

  // Viewport resize listener
  useEffect(() => {
    function onResize() {
      const w = window.innerWidth
      setViewportWidth(w)
      if (w >= 1280) {
        setRailCollapsed(false)
      } else if (w >= 1024 && w < 1280) {
        setRailCollapsed(true)
      }
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Unlock single global <audio> element on first user gesture
  useEffect(() => {
    const unlockOnce = () => {
      studioAudio.unlock()
      window.removeEventListener('pointerdown', unlockOnce)
      window.removeEventListener('keydown', unlockOnce)
    }
    window.addEventListener('pointerdown', unlockOnce, { passive: true })
    window.addEventListener('keydown', unlockOnce, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', unlockOnce)
      window.removeEventListener('keydown', unlockOnce)
    }
  }, [])

  const stopReadingAudio = useCallback(() => {
    readingSessionRef.current.active = false
    setReadingAudio(false)
    studioAudio.stop()
  }, [])

  // Subscribe to audio player state and advance sequential reading
  useEffect(() => {
    return studioAudio.subscribe(state => {
      const prev = prevAudioStatusRef.current
      prevAudioStatusRef.current = state.status
      setPlayingAudio(state.status === 'playing')

      if (prev === 'playing' && state.status === 'idle' && readingSessionRef.current.active) {
        const nextIdx = readingSessionRef.current.index + 1
        if (nextIdx < readingSessionRef.current.sentences.length) {
          readingSessionRef.current.index = nextIdx
          const nextSentence = readingSessionRef.current.sentences[nextIdx]
          setSelectedSentence(nextSentence)
          void studioAudio.play(null, { text: nextSentence })
        } else {
          readingSessionRef.current.active = false
          setReadingAudio(false)
        }
      }
    })
  }, [])

  // Subscribe to 401 unauthorized / demo_session_reset
  useEffect(() => {
    return onUnauthorized(reason => {
      stopReadingAudio()
      setTokenState(null)
      if (reason === 'demo_session_reset' && !demoRetryRef.current) {
        demoRetryRef.current = true
        void clearBooksForUser(userIdRef.current).catch(() => {})
        setBooks([])
        void loginDemo()
          .then(res => {
            setToken(res.token)
            setTokenState(res.token)
            setIsDemo(true)
            setReloadNonce(n => n + 1)
          })
          .catch(() => {
            clearToken()
            setTokenState(null)
            setIsDemo(false)
          })
      } else {
        setIsDemo(false)
      }
    })
  }, [stopReadingAudio])

  // Boot health check
  useEffect(() => {
    let active = true
    void getHealth()
      .then(health => {
        if (!active) return
        setDemoEnabled(Boolean(health.demo_enabled))
      })
      .catch(() => {
        // ignore health check errors
      })
      .finally(() => {
        if (active) setBooting(false)
      })
    return () => {
      active = false
    }
  }, [])

  // Load user preferences, highlights, decks, and local Books when authenticated
  useEffect(() => {
    if (!token) return
    let active = true

    void getPreferences()
      .then(prefs => {
        if (!active) return
        if (prefs.language === 'en' || prefs.language === 'zh') {
          setLang(prefs.language)
          setStoredLanguage(prefs.language)
        }
      })
      .catch(() => {})

    void getVocabHighlights()
      .then(res => {
        if (!active) return
        setHighlights(res.items ?? {})
      })
      .catch(() => {})

    void getDecks()
      .then(res => {
        if (!active) return
        const priv = (res.decks ?? []).filter(d => !d.is_public)
        setPrivateDecks(priv)
        const studioDeck = priv.find(d => d.name.toLowerCase() === 'studio')
        setSelectedDeckId(studioDeck ? studioDeck.id : null)
      })
      .catch(() => {})

    setBooksLoading(true)
    void listBooksForUser(userId)
      .then(rows => {
        if (active) setBooks(rows)
      })
      .catch(() => {})
      .finally(() => {
        if (active) setBooksLoading(false)
      })

    return () => {
      active = false
    }
  }, [token, userId, reloadNonce])

  // Debounce search query
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(queryInput.trim())
    }, 250)
    return () => window.clearTimeout(timer)
  }, [queryInput])

  // Fetch catalog items when filters or mode change (News / Watch only)
  useEffect(() => {
    if (!token || mode === 'books') return
    const controller = new AbortController()
    setListLoading(true)
    setListError(null)
    const source = mode === 'news' ? 'nos_news' : 'nos_mt'

    void listStudioItems(
      {
        source,
        channel,
        month,
        status: statusFilter,
        q: debouncedQuery,
        limit: 25,
      },
      controller.signal,
    )
      .then(res => {
        if (controller.signal.aborted) return
        const nextItems = res.items ?? []
        setItems(nextItems)
        setNextCursor(res.next_cursor ?? null)
        setActiveItemId(prev => {
          if (prev && nextItems.some(i => i.id === prev)) return prev
          return nextItems[0]?.id ?? null
        })
      })
      .catch(err => {
        if (controller.signal.aborted) return
        setListError(err instanceof ApiError ? err.message : t(langRef.current, 'loadError'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false)
      })

    return () => controller.abort()
  }, [token, mode, channel, month, statusFilter, debouncedQuery, reloadNonce])

  // Load content for activeItemId
  useEffect(() => {
    if (!token || mode === 'books' || activeItemId === null) {
      if (mode !== 'books') setContent(null)
      return
    }
    if (content?.item.id === activeItemId) return

    const controller = new AbortController()
    setContentLoading(true)
    setContentError(null)
    stopReadingAudio()

    void getStudioItemContent(activeItemId, controller.signal)
      .then(res => {
        if (controller.signal.aborted) return
        setContent(res)
        setSelectedSurface('')
        setSelectedWordKey('')
        setLookup(null)
        setPromoteError(null)
        if (res.item.source === 'nos_news') {
          const firstPara = res.paragraphs.find(p => p.type === 'paragraph')
          const firstSent = firstPara ? segmentDutchSentences(firstPara.text)[0] ?? '' : ''
          setSelectedSentence(firstSent)
        } else {
          setSelectedSentence(res.cues[0]?.text ?? '')
        }
      })
      .catch(err => {
        if (controller.signal.aborted) return
        setContentError(err instanceof ApiError ? err.message : t(langRef.current, 'loadError'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setContentLoading(false)
      })

    return () => controller.abort()
  }, [token, mode, activeItemId, content?.item.id, stopReadingAudio])

  const allSentences = useMemo(() => {
    if (mode === 'books' && activeBook && activeBook.kind !== 'audio') {
      const ch = activeBook.chapters[activeBook.chapterIndex]
      return ch ? ch.paragraphs.flatMap(p => segmentDutchSentences(p)) : []
    }
    if (!content) return []
    if (content.item.source === 'nos_news') {
      return content.paragraphs
        .filter(p => p.type === 'paragraph')
        .flatMap(p => segmentDutchSentences(p.text))
    }
    return content.cues.map(c => c.text)
  }, [mode, activeBook, content])

  const performLookup = useCallback(async (word: string): Promise<LookupResult | null> => {
    const key = normalizeToken(word)
    if (!key) return null
    const cached = lookupCacheRef.current.get(key)
    if (cached) return cached
    try {
      const res = await lookupWord(key)
      lookupCacheRef.current.set(key, res)
      if (res.lemma) {
        const lowerLemma = res.lemma.toLowerCase()
        setLemmaMap(prev => (prev[key] === lowerLemma ? prev : { ...prev, [key]: lowerLemma }))
      }
      return res
    } catch {
      return null
    }
  }, [])

  const handleSelectWord = useCallback(
    (surface: string, sentence: string) => {
      const key = normalizeToken(surface)
      setSelectedSurface(surface)
      setSelectedWordKey(key)
      setSelectedSentence(sentence)
      setPromoteError(null)
      if (isMobile) {
        setMobileInspectorOpen(true)
      }

      const cached = lookupCacheRef.current.get(key)
      if (cached) {
        setLookup(cached)
        setLookupLoading(false)
        return
      }

      setLookup(null)
      setLookupLoading(true)
      void performLookup(surface).then(res => {
        setLookup(res)
        setLookupLoading(false)
      })
    },
    [performLookup, isMobile],
  )

  const handleSelectSentence = useCallback((sentence: string) => {
    setSelectedSentence(sentence)
    setSelectedSurface('')
    setSelectedWordKey('')
    setLookup(null)
  }, [])

  const handleSpeakWord = useCallback(() => {
    const text = lookup?.lemma || selectedSurface
    if (!text) return
    void studioAudio.play(lookup?.audio_url, { text })
  }, [lookup, selectedSurface])

  const handleSpeakSentence = useCallback(() => {
    if (!selectedSentence) return
    void studioAudio.play(null, { text: selectedSentence })
  }, [selectedSentence])

  const startReadingSentences = useCallback(
    (sentences: string[]) => {
      if (readingAudio) {
        stopReadingAudio()
        return
      }
      if (sentences.length === 0) return
      readingSessionRef.current = { active: true, sentences, index: 0 }
      setReadingAudio(true)
      setSelectedSentence(sentences[0])
      void studioAudio.play(null, { text: sentences[0] })
    },
    [readingAudio, stopReadingAudio],
  )

  const handlePromote = useCallback(async () => {
    if (isDemo || promoting) return
    const lemma = lookup?.lemma || normalizeToken(selectedSurface)
    if (!lemma) return
    setPromoting(true)
    setPromoteError(null)
    const sourceTitle = mode === 'books' ? activeBook?.title : content?.item.title
    const sourceUrl = mode === 'books' ? undefined : content?.item.url
    try {
      const res = await promoteWord({
        lemma,
        deck_id: selectedDeckId,
        context_sentence:
          includeSentence && selectedSentence
            ? {
                nl: selectedSentence,
                source_title: sourceTitle,
                source_url: sourceUrl,
              }
            : undefined,
      })
      const lower = res.word.lemma.toLowerCase()
      setPromotedLemmas(prev => {
        const next = new Set(prev)
        next.add(lower)
        return next
      })
      setSavedWords(prev => {
        if (prev.some(w => w.lemma.toLowerCase() === lower)) return prev
        return [
          {
            lemma: res.word.lemma,
            syllables: lookup?.syllables,
            article: res.word.article ?? lookup?.article,
            pos: res.word.pos ?? lookup?.pos,
            meaning: pickMeaning(lookup, lang) || res.word.en || '',
            sentence: selectedSentence || undefined,
          },
          ...prev,
        ]
      })
      if (selectedDeckId === null && res.deck_id) {
        setSelectedDeckId(res.deck_id)
        void getDecks()
          .then(d => setPrivateDecks((d.decks ?? []).filter(deck => !deck.is_public)))
          .catch(() => {})
      }
    } catch (err) {
      setPromoteError(err instanceof ApiError ? err.message : t(lang, 'promoteError'))
    } finally {
      setPromoting(false)
    }
  }, [
    isDemo,
    promoting,
    lookup,
    selectedSurface,
    selectedDeckId,
    includeSentence,
    selectedSentence,
    mode,
    activeBook?.title,
    content,
    lang,
  ])

  const handleSaveSentenceText = useCallback(
    async (text: string) => {
      if (isDemo || !text.trim()) return
      try {
        await saveSentence({
          nl: text.trim(),
          word_id: lookup?.word_id,
          source_type: 'studio',
          source_title: mode === 'books' ? activeBook?.title : content?.item.title,
          source_url: mode === 'books' ? undefined : content?.item.url,
          target_forms: selectedSurface ? [selectedSurface] : undefined,
        })
      } catch {
        // ignore excerpt save error
      }
    },
    [isDemo, lookup?.word_id, mode, activeBook?.title, content, selectedSurface],
  )

  // Keyboard shortcuts on desktop: J / K next/prev sentence, A promote, S save sentence, Space speak
  useEffect(() => {
    if (!token || isMobile) return
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return

      const key = e.key.toLowerCase()
      if (key === 'j' && allSentences.length > 0) {
        e.preventDefault()
        const idx = allSentences.indexOf(selectedSentence)
        const next = allSentences[(idx + 1) % allSentences.length]
        setSelectedSentence(next)
      } else if (key === 'k' && allSentences.length > 0) {
        e.preventDefault()
        const idx = allSentences.indexOf(selectedSentence)
        const prev = allSentences[(idx - 1 + allSentences.length) % allSentences.length]
        setSelectedSentence(prev)
      } else if (key === 'a' && !isDemo && selectedSurface) {
        e.preventDefault()
        void handlePromote()
      } else if (key === 's' && !isDemo && selectedSentence) {
        e.preventDefault()
        void handleSaveSentenceText(selectedSentence)
      } else if (e.code === 'Space' || e.key === ' ') {
        if (selectedSurface || selectedSentence) {
          e.preventDefault()
          if (e.shiftKey || !selectedSurface) {
            handleSpeakSentence()
          } else {
            handleSpeakWord()
          }
        }
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [
    token,
    isMobile,
    allSentences,
    selectedSentence,
    selectedSurface,
    isDemo,
    handlePromote,
    handleSaveSentenceText,
    handleSpeakSentence,
    handleSpeakWord,
  ])

  function handleChangeMode(nextMode: StudioMode) {
    stopReadingAudio()
    setMobileInspectorOpen(false)
    if (nextMode === mode) {
      if (isMobile) setMobileView('list')
      if (nextMode === 'books') setBooksView('shelf')
      return
    }
    setMode(nextMode)
    writeModeToUrl(nextMode)
    setChannel('')
    setActiveItemId(null)
    setContent(null)
    setSelectedSurface('')
    setSelectedWordKey('')
    setSelectedSentence('')
    setLookup(null)
    setMobileView('list')
    if (nextMode === 'books') {
      setBooksView('shelf')
    }
  }

  function handleChangeLang(nextLang: Language) {
    setLang(nextLang)
    setStoredLanguage(nextLang)
    if (token) {
      void updatePreferences({ language: nextLang }).catch(() => {})
    }
  }

  async function handleFetchUrl(url: string): Promise<string | null> {
    try {
      const res = await fetchStudioUrl(url)
      const targetMode: StudioMode =
        res.item.source === 'nos_mt' || isYouTubeUrl(url) ? 'watch' : 'news'
      setMode(targetMode)
      writeModeToUrl(targetMode)
      setItems(prev => [res.item, ...prev.filter(i => i.id !== res.item.id)])
      setActiveItemId(res.item.id)
      setContent(res)
      if (isMobile) setMobileView('detail')
      if (targetMode === 'news') {
        const firstPara = res.paragraphs.find(p => p.type === 'paragraph')
        setSelectedSentence(firstPara ? segmentDutchSentences(firstPara.text)[0] ?? '' : '')
      } else {
        setSelectedSentence(res.cues[0]?.text ?? '')
      }
      setSelectedSurface('')
      setSelectedWordKey('')
      setLookup(null)
      return null
    } catch (err) {
      return err instanceof ApiError ? err.message : t(lang, 'urlError')
    }
  }

  async function handleLoadMore() {
    if (!nextCursor || loadingMore || mode === 'books') return
    setLoadingMore(true)
    const source = mode === 'news' ? 'nos_news' : 'nos_mt'
    try {
      const res = await listStudioItems({
        source,
        channel,
        month,
        status: statusFilter,
        q: debouncedQuery,
        limit: 25,
        cursor: nextCursor,
      })
      setItems(prev => [...prev, ...(res.items ?? [])])
      setNextCursor(res.next_cursor ?? null)
    } catch {
      // ignore
    } finally {
      setLoadingMore(false)
    }
  }

  async function handleToggleDone() {
    if (isDemo || !content || savingDone) return
    const nextStatus = content.item.progress?.status === 'done' ? 'unread' : 'done'
    setSavingDone(true)
    try {
      const updated = await updateStudioProgress(content.item.id, {
        status: nextStatus,
        progress_sec: content.item.progress?.progress_sec ?? 0,
        scroll_ratio: nextStatus === 'done' ? 1 : 0,
      })
      setContent(prev =>
        prev
          ? {
              ...prev,
              item: {
                ...prev.item,
                progress: {
                  status: updated.status,
                  progress_sec: updated.progress_sec,
                  scroll_ratio: updated.scroll_ratio,
                },
              },
            }
          : prev,
      )
      setItems(prev =>
        prev.map(item =>
          item.id === content.item.id
            ? {
                ...item,
                progress: {
                  status: updated.status,
                  progress_sec: updated.progress_sec,
                  scroll_ratio: updated.scroll_ratio,
                },
              }
            : item,
        ),
      )
    } catch {
      // ignore
    } finally {
      setSavingDone(false)
    }
  }

  // Books handlers
  function handleOpenBook(book: LocalBookRecord) {
    stopReadingAudio()
    setActiveBookId(book.id)
    setBooksView('reader')
    setSelectedSurface('')
    setSelectedWordKey('')
    setSelectedSentence('')
    setLookup(null)
  }

  function handleImportedBook(book: LocalBookRecord) {
    setBooks(prev => [book, ...prev.filter(b => b.id !== book.id)])
    handleOpenBook(book)
  }

  async function handleDeleteBook(id: string) {
    await deleteBookForUser(userId, id)
    setBooks(prev => prev.filter(b => b.id !== id))
    if (activeBookId === id) {
      setActiveBookId(null)
      setBooksView('shelf')
    }
  }

  async function handleChangeBookChapter(chapterIndex: number) {
    if (!activeBook) return
    const total = Math.max(1, activeBook.chapters.length)
    const ratio = total > 1 ? chapterIndex / (total - 1) : 1
    const updated = await updateBookProgress(userId, activeBook.id, {
      chapterIndex,
      progressRatio: ratio,
    })
    if (updated) {
      setBooks(prev => prev.map(b => (b.id === updated.id ? updated : b)))
    }
  }

  async function handleToggleBookBookmark(chapterIndex: number) {
    if (!activeBook) return
    const exists = activeBook.bookmarks.includes(chapterIndex)
    const nextBookmarks = exists
      ? activeBook.bookmarks.filter(i => i !== chapterIndex)
      : [...activeBook.bookmarks, chapterIndex].sort((a, b) => a - b)
    const updated = await updateBookProgress(userId, activeBook.id, {
      bookmarks: nextBookmarks,
    })
    if (updated) {
      setBooks(prev => prev.map(b => (b.id === updated.id ? updated : b)))
    }
  }

  async function handleAttachAudioCues(cues: SubtitleCue[]) {
    if (!activeBook) return
    const updated = await updateBookProgress(userId, activeBook.id, { cues })
    if (updated) {
      setBooks(prev => prev.map(b => (b.id === updated.id ? updated : b)))
    }
  }

  async function handleUpdateAudioPosition(positionSec: number, durationSec: number) {
    if (!activeBook) return
    const ratio = durationSec > 0 ? Math.min(1, positionSec / durationSec) : activeBook.progressRatio
    const updated = await updateBookProgress(userId, activeBook.id, {
      audioPositionSec: positionSec,
      progressRatio: ratio,
    })
    if (updated) {
      setBooks(prev => prev.map(b => (b.id === updated.id ? updated : b)))
    }
  }

  function handleAuthenticated(nextToken: string, user: AuthUser) {
    demoRetryRef.current = false
    setTokenState(nextToken)
    setIsDemo(Boolean(user.is_demo) || isDemoToken(nextToken))
  }

  if (booting && !token) {
    return (
      <div className="login-screen">
        <div className="muted-note">{t(lang, 'loading')}</div>
      </div>
    )
  }

  if (!token) {
    return (
      <LoginScreen
        lang={lang}
        demoEnabled={demoEnabled}
        onAuthenticated={handleAuthenticated}
      />
    )
  }

  const currentLemmaLower = (lookup?.lemma || normalizeToken(selectedSurface)).toLowerCase()
  const isPromoted = Boolean(currentLemmaLower && promotedLemmas.has(currentLemmaLower))
  const separablePrefix = extractSeparablePrefix(lookup)
  const activeArticle = lookup?.article === 'de' || lookup?.article === 'het' ? lookup.article : null
  const showFeedRail =
    mode !== 'books' &&
    (isMobile ? mobileView === 'list' : !railCollapsed)
  const showMainPane =
    mode === 'books' || !isMobile || mobileView === 'detail'
  const showDesktopInspector =
    !isMobile && !(mode === 'books' && booksView !== 'reader')

  return (
    <div className={`studio-shell${isMobile ? ' is-mobile' : isCompact ? ' is-compact' : ' is-desktop'}`}>
      {!isMobile && (
        <TopBar
          lang={lang}
          mode={mode}
          isCompact={isCompact}
          railCollapsed={railCollapsed}
          onToggleRail={() => setRailCollapsed(prev => !prev)}
          onChangeMode={handleChangeMode}
          onChangeLang={handleChangeLang}
        />
      )}

      <div className={`workspace${showFeedRail ? '' : ' rail-hidden'}${showDesktopInspector ? '' : ' inspector-hidden'}`}>
        {showFeedRail && (
          <FeedRail
            lang={lang}
            mode={mode}
            isDemo={isDemo}
            isMobile={isMobile}
            items={items}
            activeId={activeItemId}
            loading={listLoading}
            loadingMore={loadingMore}
            error={listError}
            hasMore={Boolean(nextCursor)}
            query={queryInput}
            statusFilter={statusFilter}
            channel={channel}
            month={month}
            onQueryChange={setQueryInput}
            onStatusFilterChange={setStatusFilter}
            onChannelChange={setChannel}
            onMonthChange={setMonth}
            onSelectItem={item => {
              if (item.id !== activeItemId) {
                setActiveItemId(item.id)
                setContent(null)
              }
              if (isMobile) setMobileView('detail')
              if (isCompact) setRailCollapsed(true)
            }}
            onFetchUrl={handleFetchUrl}
            onLoadMore={handleLoadMore}
            onRetry={() => setReloadNonce(n => n + 1)}
            onChangeLang={handleChangeLang}
          />
        )}

        {showMainPane && (
          <main
            className={`center-pane${
              mode === 'watch' && content && !contentLoading && !contentError
                ? ' center-pane-watch'
                : ''
            }`}
          >
            {mode !== 'books' && contentLoading && (
              <div className="center-empty">{t(lang, 'loading')}</div>
            )}

            {mode !== 'books' && !contentLoading && contentError && (
              <div className="center-empty">
                <span>{contentError}</span>
                <button
                  type="button"
                  className="load-more-btn"
                  onClick={() => {
                    setContent(null)
                    setReloadNonce(n => n + 1)
                  }}
                >
                  {t(lang, 'retry')}
                </button>
              </div>
            )}

            {mode !== 'books' && !contentLoading && !contentError && !content && (
              <div className="center-empty">{t(lang, 'selectItem')}</div>
            )}

            {mode === 'news' && !contentLoading && !contentError && content && (
              <NewsReader
                lang={lang}
                isDemo={isDemo}
                isMobile={isMobile}
                content={content}
                selectedSentence={selectedSentence}
                selectedWordKey={selectedWordKey}
                separablePrefix={separablePrefix}
                activeArticle={activeArticle}
                highlights={highlights}
                lemmaMap={lemmaMap}
                hoverGloss={hoverGloss}
                savingDone={savingDone}
                readingAudio={readingAudio}
                onToggleReadAudio={() => startReadingSentences(allSentences)}
                onPauseReadAudio={stopReadingAudio}
                onBackToList={() => {
                  stopReadingAudio()
                  setMobileView('list')
                }}
                onToggleDone={handleToggleDone}
                onSelectWord={handleSelectWord}
                onSelectSentence={handleSelectSentence}
                onLookupForGloss={performLookup}
                onSpeakText={text => {
                  void studioAudio.play(null, { text })
                }}
                onSaveExcerpt={text => {
                  void handleSaveSentenceText(text)
                }}
              />
            )}

            {mode === 'watch' && !contentLoading && !contentError && content && (
              <WatchPlayer
                lang={lang}
                isDemo={isDemo}
                isMobile={isMobile}
                content={content}
                selectedSurface={selectedSurface}
                selectedSentence={selectedSentence}
                selectedWordKey={selectedWordKey}
                lookup={lookup}
                isPromoted={isPromoted}
                highlights={highlights}
                lemmaMap={lemmaMap}
                savingDone={savingDone}
                onBackToList={() => setMobileView('list')}
                onToggleDone={handleToggleDone}
                onSelectWord={handleSelectWord}
                onSelectSentence={handleSelectSentence}
                onPromoteWord={() => {
                  void handlePromote()
                }}
                onOpenMobileInspector={() => setMobileInspectorOpen(true)}
              />
            )}

            {mode === 'books' && booksView === 'shelf' && (
              <BooksShelf
                lang={lang}
                isMobile={isMobile}
                books={books}
                loading={booksLoading}
                onOpenBook={handleOpenBook}
                onOpenImport={() => setBooksView('import')}
                onDeleteBook={id => {
                  void handleDeleteBook(id)
                }}
                onChangeLang={handleChangeLang}
              />
            )}

            {mode === 'books' && booksView === 'import' && (
              <BookImport
                lang={lang}
                userId={userId}
                isMobile={isMobile}
                onCancel={() => setBooksView('shelf')}
                onImported={handleImportedBook}
              />
            )}

            {mode === 'books' && booksView === 'reader' && activeBook && activeBook.kind === 'audio' && (
              <AudioReader
                lang={lang}
                book={activeBook}
                selectedSentence={selectedSentence}
                selectedWordKey={selectedWordKey}
                highlights={highlights}
                lemmaMap={lemmaMap}
                onBackToShelf={() => setBooksView('shelf')}
                onAttachCues={cues => {
                  void handleAttachAudioCues(cues)
                }}
                onUpdatePosition={(pos, dur) => {
                  void handleUpdateAudioPosition(pos, dur)
                }}
                onSelectWord={handleSelectWord}
              />
            )}

            {mode === 'books' && booksView === 'reader' && activeBook && activeBook.kind !== 'audio' && (
              <EpubReader
                lang={lang}
                book={activeBook}
                selectedSentence={selectedSentence}
                selectedWordKey={selectedWordKey}
                separablePrefix={separablePrefix}
                activeArticle={activeArticle}
                highlights={highlights}
                lemmaMap={lemmaMap}
                readingAudio={readingAudio}
                onBackToShelf={() => {
                  stopReadingAudio()
                  setBooksView('shelf')
                }}
                onChangeChapter={idx => {
                  void handleChangeBookChapter(idx)
                }}
                onToggleBookmark={idx => {
                  void handleToggleBookBookmark(idx)
                }}
                onToggleReadAudio={sentences => startReadingSentences(sentences)}
                onPauseReadAudio={stopReadingAudio}
                onSelectWord={handleSelectWord}
              />
            )}
          </main>
        )}

        {(showDesktopInspector || isMobile) && (
          <Inspector
            lang={lang}
            isDemo={isDemo}
            isMobile={isMobile}
            mobileOpen={mobileInspectorOpen}
            onCloseMobile={() => setMobileInspectorOpen(false)}
            selectedSurface={selectedSurface}
            selectedSentence={selectedSentence}
            lookup={lookup}
            lookupLoading={lookupLoading}
            isPlayingAudio={playingAudio}
            privateDecks={privateDecks}
            selectedDeckId={selectedDeckId}
            includeSentence={includeSentence}
            isPromoted={isPromoted}
            promoting={promoting}
            promoteError={promoteError}
            savedWords={savedWords}
            onSelectDeckId={setSelectedDeckId}
            onToggleIncludeSentence={setIncludeSentence}
            onSpeakWord={handleSpeakWord}
            onSpeakSentence={handleSpeakSentence}
            onPromote={() => {
              void handlePromote()
            }}
            onSelectAlternative={alt => {
              handleSelectWord(alt, selectedSentence)
            }}
          />
        )}
      </div>

      {isMobile && (
        <MobileTabBar lang={lang} mode={mode} onChangeMode={handleChangeMode} />
      )}
    </div>
  )
}
