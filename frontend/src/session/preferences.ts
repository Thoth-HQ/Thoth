import type { Language } from '../i18n/messages'
import { useSyncExternalStore } from 'react'
import { updatePreferencesApi } from '../api/client'
import type { PreferencesPatch, ReviewBatchSize, ServerPreferences } from '../types/api'

export interface UserPreferences {
  language: Language
  autoPlay: 'all' | 'off'
  articleColors: boolean
  syllableBreaks: boolean
  reviewBatchSize: ReviewBatchSize
}

const defaults: UserPreferences = Object.freeze({
  language: 'en',
  autoPlay: 'all',
  articleColors: true,
  syllableBreaks: true,
  reviewBatchSize: 0,
})

let currentUserId: number | null = null
let currentPrefs: UserPreferences = defaults
const listeners = new Set<() => void>()

function storageKey(userId: number) {
  return `thoth.prefs.v1.${userId}`
}

function same(a: UserPreferences, b: UserPreferences) {
  return a.language === b.language && a.autoPlay === b.autoPlay &&
    a.articleColors === b.articleColors &&
    a.syllableBreaks === b.syllableBreaks &&
    a.reviewBatchSize === b.reviewBatchSize
}

function normalize(raw: unknown): UserPreferences {
  if (!raw || typeof raw !== 'object') return defaults
  const record = raw as Record<string, unknown>
  const autoPlay = record.autoPlay === 'off' ? 'off' : 'all'
  const articleColors = typeof record.articleColors === 'boolean' ? record.articleColors : defaults.articleColors
  const syllableBreaks = typeof record.syllableBreaks === 'boolean' ? record.syllableBreaks : defaults.syllableBreaks
  const size = record.reviewBatchSize
  const reviewBatchSize = size === 10 || size === 20 || size === 50 ? size : 0
  const language = record.language === 'zh' ? 'zh' : 'en'
  const prefs: UserPreferences = { language, autoPlay, articleColors, syllableBreaks, reviewBatchSize }
  return same(prefs, defaults) ? defaults : Object.freeze(prefs)
}

export function toServerPreferences(prefs: UserPreferences): ServerPreferences
export function toServerPreferences(prefs: Partial<UserPreferences>): PreferencesPatch
export function toServerPreferences(prefs: Partial<UserPreferences>): PreferencesPatch {
  const patch: PreferencesPatch = {}
  if (prefs.language) patch.language = prefs.language
  if (prefs.autoPlay != null) patch.auto_play = prefs.autoPlay
  if (prefs.articleColors != null) patch.article_colors = prefs.articleColors
  if (prefs.syllableBreaks != null) patch.syllable_breaks = prefs.syllableBreaks
  if (prefs.reviewBatchSize != null) patch.review_batch_size = prefs.reviewBatchSize
  return patch
}

export function fromServerPreferences(server: ServerPreferences): UserPreferences {
  return normalize({
    language: server.language,
    autoPlay: server.auto_play,
    articleColors: server.article_colors,
    syllableBreaks: server.syllable_breaks,
    reviewBatchSize: server.review_batch_size,
  })
}

function readUserPreferences(userId: number): UserPreferences {
  try {
    const raw = localStorage.getItem(storageKey(userId))
    return raw ? normalize(JSON.parse(raw)) : defaults
  } catch {
    return defaults
  }
}

function emit() {
  listeners.forEach(listener => listener())
}

export function clearUserPreferences(userId: number) {
  try {
    localStorage.removeItem(storageKey(userId))
  } catch {
    // Storage may be unavailable.
  }
}

function loginPreferences() {
  try {
    return normalize({ language: localStorage.getItem('thoth.lang.v1') })
  } catch {
    return defaults
  }
}

export function setPreferencesUser(id: number | null) {
  currentUserId = id
  const next = id === null ? loginPreferences() : readUserPreferences(id)
  if (same(currentPrefs, next)) return
  currentPrefs = next
  emit()
}

export function getPreferences(): UserPreferences {
  return currentPrefs
}

export function updatePreferences(patch: Partial<UserPreferences>): UserPreferences {
  const next = normalize({ ...currentPrefs, ...patch })
  if (patch.language) {
    try {
      localStorage.setItem('thoth.lang.v1', next.language)
    } catch {
      // The login screen still works without storage.
    }
  }
  if (currentUserId !== null) {
    try {
      localStorage.setItem(storageKey(currentUserId), JSON.stringify(next))
    } catch {
      // Storage may be unavailable; keep in-memory state responsive.
    }
  }
  if (!same(currentPrefs, next)) {
    currentPrefs = next
    emit()
  }
  return next
}

export function hydratePreferencesFromServer(userId: number | null | undefined, server: ServerPreferences | undefined) {
  if (userId == null || userId !== currentUserId || !server) return
  updatePreferences(fromServerPreferences(server))
}

export async function savePreferences(patch: Partial<UserPreferences>): Promise<UserPreferences> {
  const owner = currentUserId
  const next = updatePreferences(patch)
  const serverPatch = toServerPreferences(patch)
  if (owner !== null && owner === currentUserId && Object.keys(serverPatch).length) {
    try {
      await updatePreferencesApi(serverPatch)
    } catch {
      // Keep local changes available offline.
    }
  }
  return next
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function usePreferences(): UserPreferences {
  return useSyncExternalStore(subscribe, getPreferences)
}
