import { getHome, getLearnSession, getReviewSession } from '../api/client'
import type { ReviewSessionResult, Word } from '../types/api'

const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' })
const today = (now = Date.now) => calendar.format(now())
let userId: number | null = null
let epoch = 0

function slot<T>(load: () => Promise<T>) {
  let entry: { day: string; request: Promise<T>; value?: T } | undefined

  function get() {
    const day = today()
    if (entry?.day === day) return entry.request
    const generation = epoch
    const request = load().then(value => {
      if (generation === epoch && entry?.request === request) entry.value = value
      return value
    }).catch(error => {
      if (entry?.request === request) entry = undefined
      throw error
    })
    entry = { day, request }
    return request
  }

  return {
    get,
    peek: () => entry?.day === today() ? entry.value : undefined,
    clear: () => { entry = undefined },
  }
}

const home = slot(getHome)
const learn = slot(getLearnSession)
const reviews = new Map<number | 'all', ReturnType<typeof slot<ReviewSessionResult>>>()

export const getHomeCached = home.get
export const getLearnSessionCached = learn.get
export const peekLearnSession = learn.peek

export function getReviewSessionCached(deckId?: number) {
  const key = deckId ?? 'all'
  let review = reviews.get(key)
  if (!review) {
    review = slot(() => getReviewSession(deckId))
    reviews.set(key, review)
  }
  return review.get()
}

export const peekReviewSession = (deckId?: number) => reviews.get(deckId ?? 'all')?.peek()

export function invalidateStudyCache() {
  epoch++
  home.clear()
  learn.clear()
  reviews.clear()
}

export function setCacheUser(id: number | null) {
  if (id !== null && id === userId) return
  userId = id
  invalidateStudyCache()
  warmed.clear()
  pending.clear()
}

export function collectItemAudioUrls(words: readonly Word[]) {
  return words.flatMap(word => [word.audio_word_url, ...word.examples.map(example => example.audio_url)])
}

function prefetch(request: Promise<{ items: { word: Word }[] }>) {
  const generation = epoch
  void request.then(({ items }) => {
    if (generation === epoch) warmAudio(collectItemAudioUrls(items.slice(0, 3).map(item => item.word)))
  }).catch(() => {})
}

export const prefetchLearnSession = () => prefetch(getLearnSessionCached())
export const prefetchReviewSession = (deckId?: number) => prefetch(getReviewSessionCached(deckId))

const maxAudioUrls = 500
const warmed = new Set<string>()
const pending = new Set<string>()
let active = 0

async function drainAudio() {
  active++
  try {
    for (const url of pending) {
      pending.delete(url)
      try {
        const response = await fetch(url)
        // Keep the slot until the full response body has downloaded.
        await response.arrayBuffer()
        if (!response.ok) warmed.delete(url)
      } catch {
        warmed.delete(url)
      }
    }
  } finally {
    active--
  }
}

export function warmAudio(urls: readonly (string | null | undefined)[]) {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } }
  if (connection?.saveData) return
  for (const url of urls) {
    if (!url?.trim() || warmed.has(url)) continue
    if (warmed.size >= maxAudioUrls) {
      const oldest = warmed.values().next().value!
      warmed.delete(oldest)
      pending.delete(oldest)
    }
    warmed.add(url)
    pending.add(url)
    if (active < 2) void drainAudio()
  }
}
