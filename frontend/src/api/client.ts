import type {
  CaptureCapabilities, CaptureCategory, CaptureCommitResult, CaptureDetail, CaptureListResult, WordCapturesResult,
  ClozePracticeResult, ClozeQueryOptions, DictionarySearchResult, DismissMistakeResult, ExportResult, ExportScope,
  ArticlePracticeResult, AuthResult, CorpusQueryOptions, CorpusSearchResult,
  CreateDeckInput, CreateSentenceInput, DeckPack, DeckSettingsPatch, DemoAuthResult,
  DeckSummary, DeckWordResult, GraduateResult, HealthResponse, HomeSummary, LearnSessionResult,
  LookupAudioResult, LookupResult, MistakeListResult, PacksManifest, PracticeAttemptInput, PracticeAttemptResult,
  PracticeSkill, PreferencesPatch, PullResult, ReviewMode,
  ReviewQueueResult, ReviewRating, ReviewResult, ReviewSessionResult, SavedSentence, SavedSentenceListResult,
  ServerPreferences, SpellingPracticeResult, SprintFinishInput, SprintFinishResult, StatsResult, VerbPracticeResult, WordExamplesResult, WordFlagsPatch, WordFlagsResult,
  WordListFilter, WordListResult, WordNote, WordNoteListResult,
} from '../types/api'

const tokenKey = 'thoth.token'
let memoryToken: string | null = null
let memoryOnly = false
let authGeneration = 0

export function getToken() {
  try {
    if (!memoryOnly) memoryToken = localStorage.getItem(tokenKey)
  } catch {
    return memoryToken
  }
  return memoryToken
}

function persist(token: string | null) {
  authGeneration++
  memoryToken = token
  try {
    if (token === null) localStorage.removeItem(tokenKey)
    else localStorage.setItem(tokenKey, token)
    memoryOnly = false
  } catch {
    memoryOnly = true
  }
}

export const setToken = (token: string) => persist(token)
export const clearToken = () => persist(null)

export class ApiError extends Error {
  constructor(public readonly status: number, message: string, public readonly isNetwork = false) {
    super(message)
    this.name = 'ApiError'
  }
}

const listeners = new Set<() => void>()

export function onUnauthorized(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function newIdempotencyKey(): string {
  return crypto.getRandomValues(new Uint32Array(4)).join('-')
}

function jsonHeaders(authenticated: boolean) {
  const headers = new Headers({ Accept: 'application/json' })
  if (authenticated) {
    const token = getToken()
    if (token) headers.set('Authorization', 'Bearer ' + token)
  }
  return headers
}

async function request<T>(path: string, method = 'GET', body?: object, idempotencyKey?: string, signal?: AbortSignal): Promise<T> {
  const headers = jsonHeaders(!path.startsWith('/auth/') && path !== '/health')
  if (body) {
    headers.set('Content-Type', 'application/json')
    headers.set('Idempotency-Key', idempotencyKey ?? newIdempotencyKey())
  }

  const init: RequestInit = { method, headers, body: JSON.stringify(body) }
  if (signal) init.signal = signal
  return readJSON<T>(await send('/api' + path, init, path !== '/auth/login' && path !== '/auth/demo'))
}

async function send(url: string, init: RequestInit, logoutOnUnauthorized: boolean) {
  const generation = authGeneration
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new ApiError(0, 'Network request failed', true)
  }
  if (response.status === 401 && logoutOnUnauthorized && generation === authGeneration) {
    clearToken()
    listeners.forEach(listener => listener())
  }
  return response
}

async function readJSON<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new ApiError(response.status, payload?.error || response.statusText || 'HTTP ' + response.status)
  }
  try {
    return await response.json()
  } catch (error) {
    throw new ApiError(response.status, 'Invalid response', error instanceof TypeError)
  }
}

export type FetchDeckPackResult =
  | { status: 200; pack: DeckPack; etag: string | null }
  | { status: 304; etag: string | null }

export async function fetchDeckPack(packUrl: string, etag?: string): Promise<FetchDeckPackResult> {
  const authenticated = packUrl.startsWith('/api/decks/')
  if ((!authenticated && !packUrl.startsWith('/packs/')) ||
      !/^\/[\w./-]+$/.test(packUrl) || packUrl.includes('..') || packUrl.includes('//')) {
    throw new ApiError(0, 'Invalid pack URL')
  }
  const headers = jsonHeaders(authenticated)
  if (etag) headers.set('If-None-Match', etag)
  const response = await send(packUrl, { method: 'GET', headers }, authenticated)
  const tag = response.headers.get('ETag')
  if (response.status === 304) return { status: 304, etag: tag ?? etag ?? null }
  return { status: 200, pack: await readJSON<DeckPack>(response), etag: tag }
}

export const getHealth = () => request<HealthResponse>('/health')
export const login = (email: string, password: string) =>
  request<AuthResult>('/auth/login', 'POST', { email, password })
export const register = (email: string, password: string, displayName = '') =>
  request<AuthResult>('/auth/register', 'POST', { email, password, display_name: displayName })
export const loginDemo = () => request<DemoAuthResult>('/auth/demo', 'POST')
export const resetDemo = () => request<{ reset: boolean }>('/demo/reset', 'POST', {})
export const getHome = () => request<HomeSummary>('/home')
export const getDecks = () => request<{ decks: DeckSummary[] }>('/decks')
export const createDeck = (input: CreateDeckInput) => request<DeckSummary>('/decks', 'POST', input)
export const deleteDeck = (id: number) => request<{ deleted: boolean }>(`/decks/${id}`, 'DELETE')
export const removeDeckFromShelf = (id: number) => request<{ removed: boolean }>(`/decks/${id}/shelf`, 'DELETE')
export const addDeckWord = (deckId: number, wordId: number, section = '') =>
  request<DeckWordResult>(`/decks/${deckId}/words`, 'POST', { word_id: wordId, section })
export const deleteDeckWord = (deckId: number, wordId: number) =>
  request<DeckWordResult>(`/decks/${deckId}/words/${wordId}`, 'DELETE')
export const getPacksManifest = () => request<PacksManifest>('/packs/manifest')
export const pullProgress = (sinceSeq = 0, limit = 500) =>
  request<PullResult>(`/sync/pull?since_seq=${sinceSeq}&limit=${limit}`)
export const updateDeckSettings = (id: number, patch: DeckSettingsPatch) =>
  request<DeckSummary>(`/decks/${id}/settings`, 'PATCH', patch)
export const getLearnSession = () => request<LearnSessionResult>('/learn/session')
export const graduateLearn = (wordId: number, hadErrors: boolean, idempotencyKey?: string, durationMs?: number) =>
  request<GraduateResult>('/learn/graduate', 'POST', {
    word_id: wordId, had_errors: hadErrors, duration_ms: durationMs,
  }, idempotencyKey)

export type ReviewRequestOptions = { deckId?: number; mode?: ReviewMode; limit?: number }

function reviewQuery(options?: number | ReviewRequestOptions) {
  const { deckId, mode, limit } = typeof options === 'number' ? { deckId: options } : options ?? {}
  const params = new URLSearchParams()
  if (deckId !== undefined) params.set('deck_id', String(deckId))
  if (mode === 'weak') params.set('mode', mode)
  if (limit !== undefined && limit > 0) params.set('limit', String(limit))
  return params.size ? '?' + params : ''
}

export const getReviewQueue = (options?: number | ReviewRequestOptions) =>
  request<ReviewQueueResult>('/review/queue' + reviewQuery(options))
export const getReviewSession = (options?: number | ReviewRequestOptions) =>
  request<ReviewSessionResult>('/review/session' + reviewQuery(options))
export const submitReview = (
  wordId: number, rating: ReviewRating, idempotencyKey?: string, options?: { durationMs?: number; allowEarly?: boolean },
) => request<ReviewResult>('/review/submit', 'POST', {
  word_id: wordId, rating, duration_ms: options?.durationMs, allow_early: options?.allowEarly === true || undefined,
}, idempotencyKey)

function definedFields(fields: object) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null))
}

export const getPreferences = () => request<ServerPreferences>('/preferences')
export const updatePreferencesApi = ({ auto_play, article_colors, syllable_breaks, review_batch_size }: PreferencesPatch) =>
  request<ServerPreferences>('/preferences', 'PATCH', definedFields({
    auto_play, article_colors, syllable_breaks, review_batch_size,
  }))
export const getWordNote = (wordId: number) => request<WordNote>(`/words/${wordId}/note`)
export const saveWordNote = (wordId: number, note: string) =>
  request<WordNote>(`/words/${wordId}/note`, 'PUT', { note })
export const listWordNotes = (page = 1, limit = 20, afterId?: number) =>
  request<WordNoteListResult>(afterId === undefined ? `/notes?page=${page}&limit=${limit}` : `/notes?after_id=${afterId}&limit=${limit}`)

function corpusParams(base: Record<string, string>, options?: CorpusQueryOptions) {
  const params = new URLSearchParams(base)
  const { register, limit, offset } = options ?? {}
  if (register !== undefined && register !== 'all') params.set('register', register)
  if (limit !== undefined && limit > 0) params.set('limit', String(limit))
  if (offset !== undefined && offset > 0) params.set('offset', String(offset))
  return params.toString()
}

export const searchCorpus = (query: string, options?: CorpusQueryOptions) =>
  request<CorpusSearchResult>('/corpus/search?' + corpusParams({ q: query }, options))

export function getWordExamples(wordId: number, options?: CorpusQueryOptions) {
  const qs = corpusParams({}, options)
  return request<WordExamplesResult>(`/words/${wordId}/examples` + (qs ? '?' + qs : ''))
}

export const listSentences = (page = 1, limit = 20, afterId?: number) =>
  request<SavedSentenceListResult>(afterId === undefined ? `/sentences?page=${page}&limit=${limit}` : `/sentences?after_id=${afterId}&limit=${limit}`)
export const saveSentence = ({ nl, word_id, en, audio_url, source_type, target_forms }: CreateSentenceInput) =>
  request<SavedSentence>('/sentences', 'POST', definedFields({
    nl, word_id, en, audio_url, source_type,
    target_forms: target_forms?.length ? target_forms : undefined,
  }))
export const deleteSentence = (id: number) => request<{ deleted: boolean }>(`/sentences/${id}`, 'DELETE')
export const getArticlePractice = (limit = 20) => request<ArticlePracticeResult>(`/practice/articles?limit=${limit}`)
export const finishArticleSprint = ({ total, correct, duration_ms }: SprintFinishInput, idempotencyKey?: string) =>
  request<SprintFinishResult>('/practice/sprint/finish', 'POST', { total, correct, duration_ms }, idempotencyKey)
export const finishPracticeSession = finishArticleSprint
export const getSpellingPractice = (limit = 15) => request<SpellingPracticeResult>(`/practice/spelling?limit=${limit}`)
export const getVerbPractice = (limit = 15) => request<VerbPracticeResult>(`/practice/verbs?limit=${limit}`)

export function recordPracticeAttempt(input: PracticeAttemptInput, idempotencyKey?: string) {
  const durationMs = input.duration_ms !== undefined && Number.isFinite(input.duration_ms)
    ? Math.max(0, Math.min(600_000, Math.round(input.duration_ms)))
    : undefined
  return request<PracticeAttemptResult>('/practice/attempts', 'POST', definedFields({
    target_kind: input.target_kind,
    target_key: input.target_key,
    word_id: input.word_id,
    skill: input.skill,
    exercise_type: input.exercise_type,
    prompt_hash: input.prompt_hash,
    correct: input.correct,
    hint_used: input.hint_used,
    error_code: input.error_code,
    duration_ms: durationMs,
    sample_prompt: input.sample_prompt,
  }), idempotencyKey)
}

export const getActiveMistakes = (limit = 10) =>
  request<MistakeListResult>(`/practice/mistakes?limit=${limit}`)
export const dismissMistake = (targetId: number, skill: PracticeSkill) =>
  request<DismissMistakeResult>('/practice/mistakes/dismiss', 'POST', { target_id: targetId, skill })

export function getClozePractice(options: ClozeQueryOptions = {}) {
  const params = new URLSearchParams()
  if (options.source) params.set('source', options.source)
  if (options.limit !== undefined && options.limit > 0) params.set('limit', String(options.limit))
  if (options.sentence_id !== undefined) params.set('sentence_id', String(options.sentence_id))
  if (options.capture_id !== undefined) params.set('capture_id', String(options.capture_id))
  if (options.word_id !== undefined) params.set('word_id', String(options.word_id))
  return request<ClozePracticeResult>('/practice/cloze' + (params.size ? '?' + params : ''))
}

export function listWords(filter: WordListFilter, options: { deckId?: number; page?: number; limit?: number } = {}) {
  const params = new URLSearchParams({ filter })
  const { deckId, page, limit } = options
  if (deckId !== undefined) params.set('deck_id', String(deckId))
  if (page !== undefined) params.set('page', String(page))
  if (limit !== undefined) params.set('limit', String(limit))
  return request<WordListResult>('/words?' + params)
}

export const updateWordFlags = (id: number, patch: WordFlagsPatch) =>
  request<WordFlagsResult>(`/words/${id}/flags`, 'PATCH', patch)
export const getStats = (days = 30) => request<StatsResult>('/stats?days=' + days)
export const lookupWord = (word: string) => request<LookupResult>('/lookup?' + new URLSearchParams({ word }))
export const lookupAudio = (word: string) => request<LookupAudioResult>('/tts/lookup?' + new URLSearchParams({ word }))

export function searchDictionary(q: string, limit = 15, signal?: AbortSignal): Promise<DictionarySearchResult> {
  const params = new URLSearchParams({ q, limit: String(limit) })
  return request('/dictionary/search?' + params, 'GET', undefined, undefined, signal)
}

export function getUserExport(scope: ExportScope = 'all'): Promise<ExportResult> {
  return request('/export?' + new URLSearchParams({ scope }))
}

async function requestFormData<T>(path: string, formData: FormData, signal?: AbortSignal) {
  const init: RequestInit = { method: 'POST', headers: jsonHeaders(true), body: formData }
  if (signal) init.signal = signal
  return readJSON<T>(await send('/api' + path, init, true))
}

export async function fetchCaptureImageBlob(imageUrl: string, signal?: AbortSignal): Promise<Blob> {
  if (!/^\/api\/captures\/\d+\/image$/.test(imageUrl)) throw new ApiError(0, 'Invalid capture image URL')
  const headers = jsonHeaders(true)
  headers.set('Accept', 'image/*')
  const init: RequestInit = { method: 'GET', headers }
  if (signal) init.signal = signal
  const response = await send(imageUrl, init, true)
  if (!response.ok) return readJSON<never>(response)
  return response.blob()
}

export const getCaptureCapabilities = () => request<CaptureCapabilities>('/captures/capabilities')

export function createCapture(input: {
  image: Blob; extractedText?: string; category?: CaptureCategory; enhance?: boolean; filename?: string
}) {
  const form = new FormData()
  form.append('image', input.image, input.filename ?? 'capture.jpg')
  if (input.extractedText !== undefined) form.append('extracted_text', input.extractedText)
  if (input.category !== undefined) form.append('category', input.category)
  if (input.enhance !== undefined) form.append('enhance', String(input.enhance))
  return requestFormData<CaptureDetail>('/captures', form)
}

export function listCaptures({ category, q, page, limit }: {
  category?: CaptureCategory; q?: string; page?: number; limit?: number
} = {}) {
  const params = new URLSearchParams()
  if (category) params.set('category', category)
  if (q) params.set('q', q)
  if (page !== undefined) params.set('page', String(page))
  if (limit !== undefined) params.set('limit', String(limit))
  return request<CaptureListResult>('/captures' + (params.size ? '?' + params : ''))
}

export const getCapture = (id: number) => request<CaptureDetail>(`/captures/${id}`)
export const updateCapture = (id: number, patch: { extracted_text?: string; category?: CaptureCategory }) =>
  request<CaptureDetail>(`/captures/${id}`, 'PATCH', patch)
export const deleteCapture = (id: number) => request<{ deleted: boolean }>(`/captures/${id}`, 'DELETE')
export const enhanceCapture = (id: number) => request<CaptureDetail>(`/captures/${id}/enhance`, 'POST', {})
export const commitCaptureWords = (id: number, wordIds: number[], deckId?: number, idempotencyKey?: string) =>
  request<CaptureCommitResult>(`/captures/${id}/commit`, 'POST', { word_ids: wordIds, deck_id: deckId }, idempotencyKey)
export const getWordCaptures = (wordId: number) => request<WordCapturesResult>(`/words/${wordId}/captures`)
