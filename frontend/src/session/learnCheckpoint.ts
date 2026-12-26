const key = 'thoth.learn.checkpoint.v1'
const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' })

export function learnDate(now: Date | number = Date.now()) {
  return calendar.format(now)
}

export interface LearnCheckpointEntry {
  wordId: number
  stage: 0 | 1 | 2
  sessionErrors: number
  lastExampleIndex: number
}

export interface LearnCheckpoint {
  version: 1
  userId: number
  deckId: number
  sessionVersion: number
  date: string
  queue: LearnCheckpointEntry[]
  savedAt: number
}

function validEntry(entry: LearnCheckpointEntry) {
  return entry != null && Number.isSafeInteger(entry.wordId) && entry.wordId > 0 &&
    (entry.stage === 0 || entry.stage === 1 || entry.stage === 2) &&
    Number.isSafeInteger(entry.sessionErrors) && entry.sessionErrors >= 0 &&
    Number.isSafeInteger(entry.lastExampleIndex) && entry.lastExampleIndex >= -1
}

export function loadLearnCheckpoint(userId: number, deckId: number, sessionVersion: number, date = learnDate()): LearnCheckpoint | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (saved?.version !== 1 || saved.userId !== userId || saved.deckId !== deckId || saved.date !== date ||
        !Number.isSafeInteger(sessionVersion) || sessionVersion <= 0 || saved.sessionVersion !== sessionVersion ||
        !Number.isSafeInteger(saved.savedAt) || saved.savedAt < 0 ||
        !Array.isArray(saved.queue) || !saved.queue.length || !saved.queue.every(validEntry)) return null
    return saved
  } catch {
    return null
  }
}

export function saveLearnCheckpoint(checkpoint: LearnCheckpoint): void {
  if (!checkpoint.queue.length) return clearLearnCheckpoint()
  try {
    localStorage.setItem(key, JSON.stringify(checkpoint, [
      'version', 'userId', 'deckId', 'sessionVersion', 'date', 'queue', 'savedAt',
      'wordId', 'stage', 'sessionErrors', 'lastExampleIndex',
    ]))
  } catch {
    // The active session remains usable without storage.
  }
}

export function clearLearnCheckpoint(): void {
  try {
    localStorage.removeItem(key)
  } catch {
    // Storage may be disabled.
  }
}
