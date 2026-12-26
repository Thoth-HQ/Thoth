import { describe, expect, it, vi } from 'vitest'
import type { LearnItem } from '../types/api'
import {
  advanceDetail, canUndo, chooseOption, commitGraduation, commitMastered,
  exportLearnCheckpointQueue, initLearnSession, markKnown, markMisremembered, markUnknown, pickExampleIndex,
  reconcileLearnSession, revealStage0, showHint, undo, updateFavorite,
} from './learnMachine'

function item(id: number): LearnItem {
  return {
    word: {
      id, lemma: 'wagen', syllables: null, variants: [], is_reflexive: false, ipa: null,
      pos: 'noun', poses: ['noun', 'verb'], article: 'de', plural: 'wagens',
      conjugations: {
        is_separable: false, auxiliary: 'hebben', present_sg: 'waagt',
        past_sg: 'waagde', past_pl: 'waagden', past_participle: 'gewaagd',
      },
      senses: [{ pos: 'noun', nl: 'auto', en: 'car' }],
      examples: [
        { id: 1, nl: 'De wagen', en: 'The car', audio_url: null, target_forms: ['wagen'] },
        { id: 2, nl: 'Wij wagen het.', en: 'We dare.', audio_url: null, target_forms: ['wagen'] },
      ],
      collocations: [], derivatives: [], morphology: null, synonyms: [], audio_word_url: null,
      status: 'new', is_favorite: false, due_at: null, reps: 0, lapses: 0,
    },
    choices: [{ word_id: id, pos: 'noun', en: 'car' }, { word_id: 99, pos: 'noun', en: 'bus' }],
  }
}

const start = (count = 1) => initLearnSession(Array.from({ length: count }, (_, i) => item(i + 1)))
const first = () => advanceDetail(chooseOption(start(), 1)).state
const second = () => advanceDetail(markKnown(first())).state

describe('Learn', () => {
  it('restores remaining words in saved order using fresh items and appends new words', () => {
    const items = [item(1), item(2), item(3), item(4)]
    const saved = [
      { wordId: 3, stage: 2, sessionErrors: 3, lastExampleIndex: 0 },
      { wordId: 5, stage: 1, sessionErrors: 2, lastExampleIndex: -1 },
      { wordId: 1, stage: 1, sessionErrors: 1, lastExampleIndex: -1 },
      { wordId: 3, stage: 0, sessionErrors: 0, lastExampleIndex: -1 },
    ] as const
    const state = reconcileLearnSession(items, saved)
    expect(state).toMatchObject({
      phase: 'stage1_2', completedCount: 0, totalCount: 4, undoStack: [],
      currentAttempt: { exampleIndex: 1, hintVisible: false, outcome: null, selectedWordId: null },
    })
    expect(state.queue[0].item).toBe(items[2])
    expect(exportLearnCheckpointQueue(state)).toEqual([
      saved[0], saved[2],
      { wordId: 2, stage: 0, sessionErrors: 0, lastExampleIndex: -1 },
      { wordId: 4, stage: 0, sessionErrors: 0, lastExampleIndex: -1 },
    ])
    expect(reconcileLearnSession([], saved)).toEqual(start(0))
    for (const empty of [null, []]) expect(reconcileLearnSession(items, empty)).toEqual(initLearnSession(items))
  })

  it('clamps progress and resets invalid or obsolete example indices', () => {
    const saved = [
      { wordId: 1, stage: 3, sessionErrors: -2, lastExampleIndex: 2 },
      { wordId: 2, stage: -1, sessionErrors: 1, lastExampleIndex: -2 },
    ] as unknown as ReturnType<typeof exportLearnCheckpointQueue>
    const state = reconcileLearnSession([item(1), item(2)], saved)
    expect(state.currentAttempt?.exampleIndex).toBe(0)
    expect(exportLearnCheckpointQueue(state)).toEqual([
      { wordId: 1, stage: 2, sessionErrors: 0, lastExampleIndex: -1 },
      { wordId: 2, stage: 0, sessionErrors: 1, lastExampleIndex: -1 },
    ])
  })

  it('resumes confirmed dots without replaying a pending detail answer', () => {
    const detail = markKnown(first())
    const restored = reconcileLearnSession([item(1)], exportLearnCheckpointQueue(detail))
    expect(restored.queue).toEqual(first().queue)
    expect(restored.currentAttempt?.outcome).toBeNull()
    expect(restored.undoStack).toEqual([])
    expect(advanceDetail(markKnown(restored)).state.queue).toEqual(second().queue)
    expect(exportLearnCheckpointQueue(markKnown(second()))[0].stage).toBe(2)
  })

  it('never counts a single choice or its reveal as a correct answer', () => {
    const target = item(1)
    const prompt = initLearnSession([{ ...target, choices: target.choices.slice(0, 1) }])
    expect(chooseOption(prompt, 1)).toBe(prompt)
    expect(markKnown(prompt)).toBe(prompt)
    const revealed = revealStage0(prompt)
    expect(advanceDetail(revealed).state).toBe(revealed)
    const retry = markUnknown(revealed)
    expect(retry.queue[0]).toMatchObject({ stage: 0, sessionErrors: 1 })
    expect(undo(retry)).toEqual(revealed)
    expect(markKnown(revealStage0(retry)).queue[0]).toMatchObject({ stage: 1, sessionErrors: 1 })
  })

  it('initializes an empty session and ignores invalid actions', () => {
    const empty = start(0)
    expect(empty).toMatchObject({ phase: 'complete', totalCount: 0, completedCount: 0, currentAttempt: null, undoStack: [] })
    expect(chooseOption(empty, 1)).toBe(empty)
    expect(commitMastered(empty, 1)).toBe(empty)
    expect(undo(empty)).toBe(empty)
    const s = start(2)
    expect(s).toMatchObject({ phase: 'stage0', totalCount: 2, completedCount: 0, undoStack: [] })
    for (const action of [showHint, markKnown, markUnknown, markMisremembered]) expect(action(s)).toBe(s)
    expect(advanceDetail(s).state).toBe(s)
    expect(commitGraduation(s, 1)).toBe(s)
  })

  it.each(['wrong', 'reveal'])('counts %s once and keeps stage zero', outcome => {
    const s = outcome === 'wrong' ? chooseOption(start(), 9) : revealStage0(start())
    expect(s).toMatchObject({ phase: 'detail', currentAttempt: { outcome, selectedWordId: outcome === 'wrong' ? 9 : null } })
    expect(chooseOption(s, 1)).toBe(s)
    expect(markMisremembered(s)).toBe(s)
    const next = advanceDetail(s).state
    expect(next.queue[0]).toMatchObject({ stage: 0, sessionErrors: 1 })
    expect(advanceDetail(next).state).toBe(next)
    expect(undo(next)).toEqual(s)
  })

  it.each([3, 5])('retests errors after %i other words', offset => {
    const pick = vi.fn(() => offset)
    const s = markMisremembered(chooseOption(start(10), 1), pick)
    expect(pick).toHaveBeenCalledWith(3, 5)
    expect(s.queue[offset]).toMatchObject({ item: { word: { id: 1 } }, stage: 0, sessionErrors: 1 })
    expect(s.phase).toBe('stage0')
  })

  it.each([5, 8])('repeats correct choices after %i other words', offset => {
    const pick = vi.fn(() => offset)
    const detail = chooseOption(start(10), 1)
    expect(detail.currentAttempt?.outcome).toBe('correct')
    const s = advanceDetail(detail, pick).state
    expect(pick).toHaveBeenCalledWith(5, 8)
    expect(s.queue[offset]).toMatchObject({ item: { word: { id: 1 } }, stage: 1, sessionErrors: 0 })
    expect(undo(s)).toEqual(detail)
  })

  it('clamps both insertion ranges to the queue end', () => {
    const detail = chooseOption(start(2), 1)
    for (const s of [advanceDetail(detail).state, markMisremembered(detail)]) {
      expect(s.queue.map(entry => entry.item.word.id)).toEqual([2, 1])
    }
  })

  it.each([first, second])('keeps the context stage through hints and retries', makeState => {
    const s = makeState()
    const hinted = showHint(s)
    expect(hinted.phase).toBe('stage1_2')
    expect(hinted.currentAttempt?.hintVisible).toBe(true)
    expect(hinted.queue).toEqual(s.queue)
    expect(chooseOption(s, 1)).toBe(s)
    expect(revealStage0(s)).toBe(s)
    const wrong = markUnknown(hinted)
    expect(wrong.currentAttempt?.outcome).toBe('wrong')
    expect(markKnown(wrong)).toBe(wrong)
    for (const retry of [advanceDetail(wrong).state, markMisremembered(markKnown(s))]) {
      expect(retry.queue[0]).toMatchObject({
        stage: s.queue[0].stage, sessionErrors: 1, lastExampleIndex: s.currentAttempt?.exampleIndex,
      })
      expect(retry.currentAttempt?.exampleIndex).not.toBe(s.currentAttempt?.exampleIndex)
      expect(retry.currentAttempt?.hintVisible).toBe(false)
    }
  })

  it('cycles examples and handles missing or single examples', () => {
    const examples = item(1).word.examples
    expect(pickExampleIndex([], -1)).toBe(-1)
    expect(pickExampleIndex(examples.slice(0, 1), 0)).toBe(0)
    expect(pickExampleIndex(examples, 1)).toBe(0)
    expect(first().currentAttempt?.exampleIndex).not.toBe(second().currentAttempt?.exampleIndex)
  })

  it.each([true, false])('waits for graduation confirmation with hadErrors=%s', hadErrors => {
    const s = hadErrors ? advanceDetail(markUnknown(second())).state : second()
    const detail = markKnown(showHint(s))
    expect(advanceDetail(detail)).toEqual({ state: detail, graduate: { wordId: 1, hadErrors } })
    expect(canUndo(detail)).toBe(true)
    expect(commitGraduation(detail, 2)).toBe(detail)
    const done = commitGraduation(detail, 1)
    expect(done).toMatchObject({ phase: 'complete', completedCount: 1, queue: [], undoStack: [] })
    expect(commitGraduation(done, 1)).toBe(done)
    expect(undo(done)).toBe(done)
  })

  it('continues after graduation and mastery and rejects stale confirmations', () => {
    let s = start(2)
    for (const id of [1, 2]) s = advanceDetail(chooseOption(s, id)).state
    for (let i = 0; i < 2; i++) s = advanceDetail(markKnown(s)).state
    for (const next of [commitGraduation(markKnown(s), 1), commitMastered(s, 1)]) {
      expect(next).toMatchObject({ phase: 'stage1_2', completedCount: 1, totalCount: 2 })
      expect(next.queue[0].item.word.id).toBe(2)
      expect(canUndo(next)).toBe(false)
      expect(commitMastered(next, 1)).toBe(next)
      expect(commitMastered(next, 2).phase).toBe('complete')
    }
  })

  it('applies delayed mastery to the matching word while preserving the active attempt', () => {
    const s = chooseOption(advanceDetail(chooseOption(start(2), 1)).state, 2)
    const next = commitMastered(s, 1)
    expect(next.queue.map(entry => entry.item.word.id)).toEqual([2])
    expect(next.currentAttempt).toEqual(s.currentAttempt)
    expect(next.phase).toBe('detail')
    expect(next.completedCount).toBe(1)
    expect(canUndo(next)).toBe(false)
  })

  it('retains the saved favorite through multiple local undos without mutating earlier state', () => {
    const s = second()
    const saved = updateFavorite(s, 1, true)
    expect(s.queue[0].item.word.is_favorite).toBe(false)
    for (const snapshot of [saved, undo(saved), undo(undo(saved))]) {
      expect(snapshot.queue[0].item.word.is_favorite).toBe(true)
    }
    expect(canUndo(undo(undo(saved)))).toBe(false)
    expect(updateFavorite(saved, 1, false)).toEqual(s)
  })
})
