import type {
  AuthResult,
  CreateSentenceRequest,
  DeckSummary,
  DemoAuthResult,
  HealthResponse,
  Language,
  LookupAudioResult,
  LookupResult,
  PreferencesPatch,
  PromoteWordRequest,
  PromoteWordResponse,
  SavedSentence,
  ServerPreferences,
  StudioContentResponse,
  StudioItemsResponse,
  StudioProgressResponse,
  StudioProgressUpdate,
  StudioSource,
  VocabHighlightsResponse,
} from '../types.ts'

const TOKEN_KEY = 'thoth.token'
const LANG_KEY = 'thoth.lang.v1'

let memoryToken: string | null = null
let memoryOnly = false
let authGeneration = 0

export function getToken(): string | null {
  try {
    if (!memoryOnly) memoryToken = localStorage.getItem(TOKEN_KEY)
  } catch {
    return memoryToken
  }
  return memoryToken
}

function persistToken(token: string | null) {
  authGeneration++
  memoryToken = token
  try {
    if (token === null) localStorage.removeItem(TOKEN_KEY)
    else localStorage.setItem(TOKEN_KEY, token)
    memoryOnly = false
  } catch {
    memoryOnly = true
  }
}

export const setToken = (token: string) => persistToken(token)
export const clearToken = () => persistToken(null)

export function getStoredLanguage(): Language {
  try {
    const raw = localStorage.getItem(LANG_KEY)
    if (raw === 'zh' || raw === 'en') return raw
  } catch {
    // ignore storage errors
  }
  return 'en'
}

export function setStoredLanguage(lang: Language) {
  try {
    localStorage.setItem(LANG_KEY, lang)
  } catch {
    // ignore storage errors
  }
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly isNetwork = false,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export type UnauthorizedReason = 'unauthorized' | 'demo_session_reset'

const unauthorizedListeners = new Set<(reason: UnauthorizedReason) => void>()

export function onUnauthorized(listener: (reason: UnauthorizedReason) => void) {
  unauthorizedListeners.add(listener)
  return () => {
    unauthorizedListeners.delete(listener)
  }
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    return Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function jsonHeaders(authenticated: boolean): Headers {
  const headers = new Headers({ Accept: 'application/json' })
  if (authenticated) {
    const token = getToken()
    if (token) headers.set('Authorization', `Bearer ${token}`)
  }
  return headers
}

async function send(url: string, init: RequestInit, logoutOnUnauthorized: boolean): Promise<Response> {
  const generation = authGeneration
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new ApiError(0, 'Network request failed', true)
  }

  if (response.status === 401 && logoutOnUnauthorized && generation === authGeneration) {
    const payload = await response.clone().json().catch(() => null)
    if (generation === authGeneration) {
      clearToken()
      const reason: UnauthorizedReason =
        payload?.error === 'demo_session_reset' ? 'demo_session_reset' : 'unauthorized'
      unauthorizedListeners.forEach(listener => listener(reason))
    }
  }
  return response
}

async function readJSON<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new ApiError(response.status, payload?.error || response.statusText || `HTTP ${response.status}`)
  }
  try {
    return await response.json() as T
  } catch (error) {
    throw new ApiError(response.status, 'Invalid response', error instanceof TypeError)
  }
}

async function request<T>(
  path: string,
  method = 'GET',
  body?: object,
  idempotencyKey?: string,
  signal?: AbortSignal,
): Promise<T> {
  const authenticated = !path.startsWith('/auth/') && path !== '/health'
  const headers = jsonHeaders(authenticated)
  if (body) {
    headers.set('Content-Type', 'application/json')
    headers.set('Idempotency-Key', idempotencyKey ?? newIdempotencyKey())
  }
  const init: RequestInit = {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  }
  if (signal) init.signal = signal
  const logoutOnUnauthorized = path !== '/auth/login' && path !== '/auth/demo'
  return readJSON<T>(await send(`/api${path}`, init, logoutOnUnauthorized))
}

export const getHealth = () => request<HealthResponse>('/health')
export const login = (email: string, password: string) =>
  request<AuthResult>('/auth/login', 'POST', { email, password })
export const loginDemo = () => request<DemoAuthResult>('/auth/demo', 'POST')

export const getPreferences = () => request<ServerPreferences>('/preferences')
export const updatePreferences = (patch: PreferencesPatch) =>
  request<ServerPreferences>('/preferences', 'PATCH', patch)

export interface ListStudioItemsParams {
  source: StudioSource
  channel?: string
  month?: string
  status?: 'all' | 'unread' | 'in_progress' | 'done'
  q?: string
  limit?: number
  cursor?: string | null
}

export function listStudioItems(params: ListStudioItemsParams, signal?: AbortSignal) {
  const qs = new URLSearchParams()
  qs.set('source', params.source)
  if (params.channel) qs.set('channel', params.channel)
  if (params.month) qs.set('month', params.month)
  if (params.status) qs.set('status', params.status)
  if (params.q) qs.set('q', params.q)
  qs.set('limit', String(params.limit ?? 25))
  if (params.cursor) qs.set('cursor', params.cursor)
  return request<StudioItemsResponse>(`/studio/items?${qs.toString()}`, 'GET', undefined, undefined, signal)
}

export const getStudioItemContent = (id: number, signal?: AbortSignal) =>
  request<StudioContentResponse>(`/studio/items/${id}/content`, 'GET', undefined, undefined, signal)

export const fetchStudioUrl = (url: string) =>
  request<StudioContentResponse>('/studio/fetch-url', 'POST', { url })

export const updateStudioProgress = (id: number, update: StudioProgressUpdate) =>
  request<StudioProgressResponse>(`/studio/items/${id}/progress`, 'PUT', update)

export const getVocabHighlights = () =>
  request<VocabHighlightsResponse>('/studio/vocab-highlights')

export const getDecks = () =>
  request<{ decks: DeckSummary[] }>('/decks')

export const lookupWord = (word: string, signal?: AbortSignal) =>
  request<LookupResult>(`/lookup?${new URLSearchParams({ word }).toString()}`, 'GET', undefined, undefined, signal)

export const lookupAudio = (word: string) =>
  request<LookupAudioResult>(`/tts/lookup?${new URLSearchParams({ word }).toString()}`)

export const promoteWord = (payload: PromoteWordRequest, idempotencyKey?: string) =>
  request<PromoteWordResponse>('/words/promote', 'POST', payload, idempotencyKey)

export const saveSentence = (payload: CreateSentenceRequest, idempotencyKey?: string) =>
  request<SavedSentence>('/sentences', 'POST', payload, idempotencyKey)
