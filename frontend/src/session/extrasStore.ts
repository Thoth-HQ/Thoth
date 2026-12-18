import { useSyncExternalStore } from 'react'
import { deleteSentence, listSentences, listWordNotes, saveSentence, saveWordNote } from '../api/client'
import type { CreateSentenceInput, SavedSentence, WordNote } from '../types/api'

let currentUserId: number | null = null
let epoch = 0
let hydrated = false
let notesByWordId = new Map<number, string>()
let sentenceIdByNl = new Map<string, number>()
let syncPromise: Promise<void> | undefined
const editedNotes = new Set<number>()
const editedSentences = new Set<string>()
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function setExtrasUser(id: number | null): void {
  if (currentUserId === id) return
  currentUserId = id
  epoch++
  hydrated = false
  syncPromise = undefined
  notesByWordId.clear()
  sentenceIdByNl.clear()
  editedNotes.clear()
  editedSentences.clear()
  emit()
}

function current(userId: number | null, generation: number) {
  return userId !== null && userId === currentUserId && generation === epoch
}

// Preserve edits and deletions committed while the list requests were pending.
function preserveEdits<K, V>(incoming: Map<K, V>, cached: Map<K, V>, edited: Set<K>) {
  for (const key of edited) {
    const value = cached.get(key)
    if (value === undefined) incoming.delete(key)
    else incoming.set(key, value)
  }
  return incoming
}

export function syncUserExtras(userId: number): Promise<void> {
  if (userId !== currentUserId) return Promise.resolve()
  if (syncPromise) return syncPromise
  const generation = epoch
  async function loadPages<T>(
    list: (page: number, limit: number, afterId?: number) => Promise<{ items: T[] }>,
    getId: (item: T) => number,
  ): Promise<{ rows: T[]; complete: boolean }> {
    const rows: T[] = []
    const limit = 100
    let afterId = 0
    for (let page = 1; page <= 200; page++) {
      if (!current(userId, generation)) return { rows, complete: false }
      const result = await list(1, limit, afterId)
      const items = Array.isArray(result?.items) ? result.items : []
      rows.push(...items)
      if (items.length < limit) return { rows, complete: true }
      const nextAfterId = getId(items[items.length - 1])
      if (!Number.isFinite(nextAfterId) || nextAfterId <= afterId) return { rows, complete: false }
      afterId = nextAfterId
    }
    return { rows, complete: false }
  }
  syncPromise = Promise.all([
    loadPages(listWordNotes, item => item.word_id),
    loadPages(listSentences, item => item.id),
  ])
    .then(([noteResult, sentenceResult]) => {
      if (!current(userId, generation)) return
      const nextNotes = new Map(noteResult.rows.map(item => [item.word_id, item.note]))
      const nextSentences = new Map(sentenceResult.rows.map(item => [item.nl, item.id]))
      notesByWordId = preserveEdits(nextNotes, notesByWordId, editedNotes)
      sentenceIdByNl = preserveEdits(nextSentences, sentenceIdByNl, editedSentences)
      hydrated = noteResult.complete && sentenceResult.complete
      emit()
    })
    .catch(() => {
      // Retain the last complete snapshot when a background read fails.
    })
    .finally(() => {
      if (!current(userId, generation)) return
      syncPromise = undefined
      editedNotes.clear()
      editedSentences.clear()
    })
  return syncPromise
}

export function ensureUserExtrasSynced(userId: number): Promise<void> {
  if (userId !== currentUserId || hydrated) return Promise.resolve()
  return syncUserExtras(userId)
}

export function setWordNoteLocal(wordId: number, note: string): void {
  if (currentUserId === null) return
  if (syncPromise) editedNotes.add(wordId)
  if (note) notesByWordId.set(wordId, note)
  else notesByWordId.delete(wordId)
  emit()
}

export async function saveNote(wordId: number, note: string): Promise<WordNote> {
  const owner = currentUserId
  const generation = epoch
  const result = await saveWordNote(wordId, note)
  if (current(owner, generation)) setWordNoteLocal(wordId, result.note)
  return result
}

function setSentenceLocal(nl: string, id?: number) {
  if (currentUserId === null) return
  const key = nl.trim()
  if (syncPromise) editedSentences.add(key)
  if (id === undefined) sentenceIdByNl.delete(key)
  else sentenceIdByNl.set(key, id)
  emit()
}

export function removeSavedSentenceLocal(nl: string): void {
  setSentenceLocal(nl)
}

export async function toggleSavedSentence(input: CreateSentenceInput): Promise<SavedSentence | null> {
  const owner = currentUserId
  const generation = epoch
  const id = getSavedSentenceId(input.nl)
  if (id !== undefined) {
    await deleteSentence(id)
    if (current(owner, generation)) removeSavedSentenceLocal(input.nl)
    return null
  }
  const saved = await saveSentence(input)
  if (current(owner, generation)) setSentenceLocal(saved.nl, saved.id)
  return saved
}

export function getCachedWordNote(wordId: number): string {
  return notesByWordId.get(wordId) ?? ''
}

export function getSavedSentenceId(nl: string): number | undefined {
  return sentenceIdByNl.get(nl.trim())
}

export function useWordNote(wordId: number): string {
  return useSyncExternalStore(subscribe, () => getCachedWordNote(wordId))
}

export function useSavedSentenceId(nl: string): number | undefined {
  return useSyncExternalStore(subscribe, () => getSavedSentenceId(nl))
}
