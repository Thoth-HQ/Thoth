import type { LearnItem, WordExample } from '../types/api'
import type { LearnCheckpointEntry } from './learnCheckpoint'

interface LearnEntry extends Omit<LearnCheckpointEntry, 'wordId'> {
  item: LearnItem
}

interface LearnAttempt {
  exampleIndex: number
  hintVisible: boolean
  outcome: 'correct' | 'wrong' | 'reveal' | null
  selectedWordId: number | null
}

interface Snapshot {
  queue: LearnEntry[]
  phase: 'stage0' | 'selfGrade' | 'stage1_2' | 'detail' | 'complete'
  currentAttempt: LearnAttempt | null
}

export interface LearnState extends Snapshot {
  completedCount: number
  totalCount: number
  undoStack: Snapshot[]
}

export interface AdvanceResult {
  state: LearnState
  graduate?: { wordId: number; hadErrors: boolean }
}

type PickOffset = (min: number, max: number) => number

const randomOffset: PickOffset = (min, max) => min + Math.floor(Math.random() * (max - min + 1))

export function pickExampleIndex(examples: readonly WordExample[], lastExampleIndex: number) {
  return examples.length ? (lastExampleIndex + 1) % examples.length : -1
}

function present(queue: LearnEntry[]): Snapshot {
  const entry = queue[0]
  if (!entry) return { queue, phase: 'complete', currentAttempt: null }
  return {
    queue,
    phase: entry.stage === 0 ? 'stage0' : 'stage1_2',
    currentAttempt: {
      exampleIndex: entry.stage === 0 ? -1 : pickExampleIndex(entry.item.word.examples, entry.lastExampleIndex),
      hintVisible: false,
      outcome: null,
      selectedWordId: null,
    },
  }
}

function initialEntry(item: LearnItem): LearnEntry {
  return { item, stage: 0, sessionErrors: 0, lastExampleIndex: -1 }
}

function start(queue: LearnEntry[]): LearnState {
  return { ...present(queue), completedCount: 0, totalCount: queue.length, undoStack: [] }
}

export function initLearnSession(items: LearnItem[]): LearnState {
  return start(items.map(initialEntry))
}

export function reconcileLearnSession(items: LearnItem[], savedQueue: readonly LearnCheckpointEntry[] | null): LearnState {
  if (!savedQueue?.length) return initLearnSession(items)
  const remaining = new Map(items.map(item => [item.word.id, item]))
  const queue: LearnEntry[] = []
  for (const { wordId, stage, sessionErrors, lastExampleIndex } of savedQueue) {
    const item = remaining.get(wordId)
    if (!item) continue
    remaining.delete(wordId)
    queue.push({
      item,
      stage: stage >= 2 ? 2 : stage >= 1 ? 1 : 0,
      sessionErrors: Number.isSafeInteger(sessionErrors) && sessionErrors > 0 ? sessionErrors : 0,
      lastExampleIndex: Number.isInteger(lastExampleIndex) && lastExampleIndex >= 0 &&
        lastExampleIndex < item.word.examples.length ? lastExampleIndex : -1,
    })
  }
  for (const item of remaining.values()) queue.push(initialEntry(item))
  return start(queue)
}

export function exportLearnCheckpointQueue(state: LearnState): LearnCheckpointEntry[] {
  // Detail shows a provisional dot until the answer is confirmed or corrected.
  return state.queue.map(({ item, stage, sessionErrors, lastExampleIndex }) => ({
    wordId: item.word.id, stage, sessionErrors, lastExampleIndex,
  }))
}

function answer(state: LearnState, outcome: NonNullable<LearnAttempt['outcome']>, selectedWordId: number | null = null): LearnState {
  if (!state.currentAttempt) return state
  return { ...state, phase: 'detail', currentAttempt: { ...state.currentAttempt, outcome, selectedWordId } }
}

export function chooseOption(state: LearnState, wordId: number) {
  if (state.phase !== 'stage0' || state.queue[0].item.choices.length < 2) return state
  return answer(state, state.queue[0].item.word.id === wordId ? 'correct' : 'wrong', wordId)
}

export function revealStage0(state: LearnState): LearnState {
  if (state.phase !== 'stage0') return state
  return state.queue[0].item.choices.length <= 1 ? { ...state, phase: 'selfGrade' } : answer(state, 'reveal')
}

function grade(state: LearnState, correct: boolean) {
  if (state.phase === 'selfGrade') return requeue(state, correct, randomOffset)
  return state.phase === 'stage1_2' ? answer(state, correct ? 'correct' : 'wrong') : state
}

export const markKnown = (state: LearnState) => grade(state, true)
export const markUnknown = (state: LearnState) => grade(state, false)

export function showHint(state: LearnState): LearnState {
  if (state.phase !== 'stage1_2' || !state.currentAttempt) return state
  return { ...state, currentAttempt: { ...state.currentAttempt, hintVisible: true } }
}

function requeue(state: LearnState, correct: boolean, pickOffset: PickOffset): LearnState {
  const { queue, phase, currentAttempt } = state
  if (!currentAttempt) return state
  const [entry, ...rest] = queue
  const offset = correct ? pickOffset(5, 8) : pickOffset(3, 5)
  rest.splice(offset, 0, {
    ...entry,
    stage: correct ? (entry.stage === 0 ? 1 : 2) : entry.stage,
    sessionErrors: entry.sessionErrors + (correct ? 0 : 1),
    lastExampleIndex: currentAttempt.exampleIndex,
  })
  return {
    ...state,
    ...present(rest),
    undoStack: [...state.undoStack, { queue, phase, currentAttempt }],
  }
}

export function markMisremembered(state: LearnState, pickOffset = randomOffset) {
  if (state.phase !== 'detail' || state.currentAttempt?.outcome !== 'correct') return state
  return requeue(state, false, pickOffset)
}

function readyToGraduate(state: LearnState) {
  return state.phase === 'detail' && state.currentAttempt?.outcome === 'correct' && state.queue[0].stage === 2
}

export function advanceDetail(state: LearnState, pickOffset = randomOffset): AdvanceResult {
  if (state.phase !== 'detail' || !state.currentAttempt?.outcome) return { state }
  if (readyToGraduate(state)) {
    const { item, sessionErrors } = state.queue[0]
    return { state, graduate: { wordId: item.word.id, hadErrors: sessionErrors > 0 } }
  }
  return { state: requeue(state, state.currentAttempt.outcome === 'correct', pickOffset) }
}

function removeCommitted(state: LearnState, index: number): LearnState {
  if (index < 0) return state
  const queue = state.queue.slice()
  queue.splice(index, 1)
  return {
    ...state,
    ...(index === 0 ? present(queue) : { queue }),
    completedCount: state.completedCount + 1,
    undoStack: [],
  }
}

export function commitMastered(state: LearnState, wordId: number) {
  return removeCommitted(state, state.queue.findIndex(entry => entry.item.word.id === wordId))
}

export function commitGraduation(state: LearnState, wordId: number) {
  if (!readyToGraduate(state) || state.queue[0].item.word.id !== wordId) return state
  return removeCommitted(state, 0)
}

export function updateFavorite(state: LearnState, wordId: number, isFavorite: boolean): LearnState {
  function update(queue: LearnEntry[]) {
    return queue.map(entry => {
      const { item } = entry
      if (item.word.id !== wordId) return entry
      return { ...entry, item: { ...item, word: { ...item.word, is_favorite: isFavorite } } }
    })
  }
  return {
    ...state,
    queue: update(state.queue),
    undoStack: state.undoStack.map(snapshot => ({ ...snapshot, queue: update(snapshot.queue) })),
  }
}

export const canUndo = (state: LearnState) => state.undoStack.length > 0

export function undo(state: LearnState): LearnState {
  const previous = state.undoStack.at(-1)
  if (!previous) return state
  return { ...state, ...previous, undoStack: state.undoStack.slice(0, -1) }
}
