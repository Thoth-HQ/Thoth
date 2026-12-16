import type {
  AuthResult, CreateDeckInput, DeckPack, DeckSettingsPatch, DeckSummary, DeckWordResult,
  GraduateResult, HealthResponse, HomeSummary, LearnSessionResult, LookupAudioResult,
  LookupResult, PacksManifest, PullResult, ReviewQueueResult, ReviewRating, ReviewResult,
  ReviewSessionResult, StatsResult, WordFlagsPatch, WordFlagsResult, WordListFilter, WordListResult,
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

async function request<T>(path: string, method = 'GET', body?: object, idempotencyKey?: string): Promise<T> {
  const headers = jsonHeaders(!path.startsWith('/auth/') && path !== '/health')
  if (body) {
    headers.set('Content-Type', 'application/json')
    headers.set('Idempotency-Key', idempotencyKey ?? newIdempotencyKey())
  }

  const init = { method, headers, body: JSON.stringify(body) }
  return readJSON<T>(await send('/api' + path, init, path !== '/auth/login'))
}

async function send(url: string, init: RequestInit, logoutOnUnauthorized: boolean) {
  const generation = authGeneration
  let response: Response
  try {
    response = await fetch(url, init)
  } catch {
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
export const getReviewQueue = (deckId?: number) =>
  request<ReviewQueueResult>('/review/queue' + (deckId === undefined ? '' : '?deck_id=' + deckId))
export const updateDeckSettings = (id: number, patch: DeckSettingsPatch) =>
  request<DeckSummary>(`/decks/${id}/settings`, 'PATCH', patch)
export const getLearnSession = () => request<LearnSessionResult>('/learn/session')
export const graduateLearn = (wordId: number, hadErrors: boolean, idempotencyKey?: string) =>
  request<GraduateResult>('/learn/graduate', 'POST', { word_id: wordId, had_errors: hadErrors }, idempotencyKey)
export const getReviewSession = (deckId?: number) =>
  request<ReviewSessionResult>('/review/session' + (deckId === undefined ? '' : '?deck_id=' + deckId))
export const submitReview = (wordId: number, rating: ReviewRating, idempotencyKey?: string) =>
  request<ReviewResult>('/review/submit', 'POST', { word_id: wordId, rating }, idempotencyKey)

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
