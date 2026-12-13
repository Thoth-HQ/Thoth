import type { LearnItem, WordExample } from '../types/api'

export interface LearnEntry {
  item: LearnItem
  stage: 0 | 1 | 2
  sessionErrors: number
  lastExampleIndex: number
}

export interface LearnAttempt {
  exampleIndex: number
  hintVisible: boolean
  outcome: 'correct' | 'wrong' | 'reveal' | null
  selectedWordId: number | null
}

interface Snapshot {
  queue: LearnEntry[]
  phase: 'stage0' | 'stage1_2' | 'detail' | 'complete'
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

export function initLearnSession(items: LearnItem[]): LearnState {
  const queue = items.map(item => ({ item, stage: 0 as const, sessionErrors: 0, lastExampleIndex: -1 }))
  return { ...present(queue), completedCount: 0, totalCount: items.length, undoStack: [] }
}

function answer(state: LearnState, outcome: NonNullable<LearnAttempt['outcome']>, selectedWordId: number | null = null): LearnState {
  if (!state.currentAttempt) return state
  return { ...state, phase: 'detail', currentAttempt: { ...state.currentAttempt, outcome, selectedWordId } }
}

export function chooseOption(state: LearnState, wordId: number) {
  if (state.phase !== 'stage0') return state
  return answer(state, state.queue[0].item.word.id === wordId ? 'correct' : 'wrong', wordId)
}

export const revealStage0 = (state: LearnState) => state.phase === 'stage0' ? answer(state, 'reveal') : state
export const markKnown = (state: LearnState) => state.phase === 'stage1_2' ? answer(state, 'correct') : state
export const markUnknown = (state: LearnState) => state.phase === 'stage1_2' ? answer(state, 'wrong') : state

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
