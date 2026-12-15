import type {
  AuthResult, DeckSettingsPatch, DeckSummary, GraduateResult, HealthResponse,
  HomeSummary, LearnSessionResult, LookupAudioResult, LookupResult, ReviewRating,
  ReviewResult, ReviewSessionResult, StatsResult, WordFlagsPatch, WordFlagsResult,
  WordListFilter, WordListResult,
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

async function request<T>(path: string, method = 'GET', body?: object, idempotencyKey?: string): Promise<T> {
  const generation = authGeneration
  const headers = new Headers({ Accept: 'application/json' })
  if (!path.startsWith('/auth/') && path !== '/health') {
    const token = getToken()
    if (token) headers.set('Authorization', 'Bearer ' + token)
  }
  if (body) {
    headers.set('Content-Type', 'application/json')
    headers.set('Idempotency-Key', idempotencyKey ?? newIdempotencyKey())
  }

  let response: Response
  try {
    response = await fetch('/api' + path, { method, headers, body: JSON.stringify(body) })
  } catch {
    throw new ApiError(0, 'Network request failed', true)
  }
  if (response.status === 401 && path !== '/auth/login' && generation === authGeneration) {
    clearToken()
    listeners.forEach(listener => listener())
  }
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

export const getHealth = () => request<HealthResponse>('/health')
export const login = (email: string, password: string) =>
  request<AuthResult>('/auth/login', 'POST', { email, password })
export const register = (email: string, password: string, displayName = '') =>
  request<AuthResult>('/auth/register', 'POST', { email, password, display_name: displayName })
export const getHome = () => request<HomeSummary>('/home')
export const getDecks = () => request<{ decks: DeckSummary[] }>('/decks')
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
