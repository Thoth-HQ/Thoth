import { useEffect, useMemo, useRef, useState } from 'react'
import { graduateLearn, newIdempotencyKey, updateWordFlags } from '../api/client'
import { AddToDeckSheet } from '../components/AddToDeckSheet'
import { Icon } from '../components/Icons'
import { useLoad } from '../components/LoadState'
import type { Mastery } from '../components/MasteryDots'
import { Context, primary, RatingButton, SessionState, useShortcuts, useStudy } from '../components/StudySession'
import { StudyTopBar } from '../components/StudyTopBar'
import { scrollArea, WordDetail, WordHead } from '../components/WordDetail'
import { WordPhotoSheet } from '../components/WordPhotoSheet'
import { collectItemAudioUrls, getLearnSessionCached, invalidateLearnSession, invalidateStudyCache, peekLearnSession, recordStudyMutation, warmAudio } from '../session/cache'
import { ensureUserExtrasSynced } from '../session/extrasStore'
import { learnDate, loadLearnCheckpoint, saveLearnCheckpoint } from '../session/learnCheckpoint'
import { isPackStoreSupported } from '../session/packStore'
import {
  advanceDetail, canUndo, chooseOption, commitGraduation, commitMastered, exportLearnCheckpointQueue,
  markKnown, markMisremembered, markUnknown, reconcileLearnSession, revealStage0, showHint, undo, updateFavorite, type LearnState,
} from '../session/learnMachine'
import { createStudyTimer } from '../session/timer'
import type { Word } from '../types/api'

export function LearnPage({ userId }: { userId: number }) {
  const { data: session = peekLearnSession(), setData, failed, retry } = useLoad(getLearnSessionCached)
  const [progress, setProgress] = useState<LearnState>()
  const date = useMemo(() => learnDate(), [session])
  const deckId = session?.deck_id
  const sessionVersion = session?.session_version
  const state = useMemo(() => {
    if (progress || !session) return progress
    const saved = deckId == null || sessionVersion == null ? null : loadLearnCheckpoint(userId, deckId, sessionVersion, date)
    return reconcileLearnSession(session.items, saved?.queue ?? null)
  }, [progress, session, userId, deckId, sessionVersion, date])
  const entry = state?.queue[0]
  const attempt = state?.currentAttempt
  const word = entry?.item.word
  const detail = state?.phase === 'detail'
  const stage0 = state?.phase === 'stage0'
  const correct = attempt?.outcome === 'correct'
  const selfGrade = state?.phase === 'selfGrade'
  const study = useStudy(word, detail || selfGrade, userId)
  const graduationKey = useRef<{ key: string; durationMs: number } | null>(null)
  const timerRef = useRef<ReturnType<typeof createStudyTimer> | null>(null)
  const [deckSheetWord, setDeckSheetWord] = useState<Word | null>(null)
  const [photoWord, setPhotoWord] = useState<Word | null>(null)

  useEffect(() => {
    const timer = createStudyTimer()
    timerRef.current = timer
    return () => {
      timer.dispose()
      if (timerRef.current === timer) timerRef.current = null
    }
  }, [])

  useEffect(() => {
    if (userId && isPackStoreSupported()) void ensureUserExtrasSynced(userId)
  }, [userId])

  useEffect(() => {
    timerRef.current?.reset()
  }, [word?.id, state?.currentAttempt])

  useEffect(() => {
    if (!state || deckId == null || sessionVersion == null) return
    saveLearnCheckpoint({ version: 1, userId, deckId, sessionVersion, date, queue: exportLearnCheckpointQueue(state), savedAt: Date.now() })
  }, [state?.queue, userId, deckId, sessionVersion, date])

  useEffect(() => {
    if (state) warmAudio(collectItemAudioUrls(state.queue.slice(0, 3).map(entry => entry.item.word)))
  }, [state?.queue])

  function reload() {
    invalidateStudyCache()
    setProgress(undefined)
    retry()
  }

  function change(next: LearnState) {
    if (next.currentAttempt !== attempt) graduationKey.current = null
    study.clearError()
    setProgress(next)
  }

  async function resync() {
    invalidateLearnSession()
    graduationKey.current = null
    study.setNotice('Queue updated, syncing')
    try {
      const fresh = await getLearnSessionCached()
      setData(fresh)
      setProgress(undefined)
      study.setNotice('Queue synced')
    } catch {
      study.setNotice('')
      reload()
    }
  }

  function advance() {
    if (!state || !session) return
    const result = advanceDetail(state)
    const { graduate } = result
    if (!graduate) return change(result.state)
    void study.save(async () => {
      graduationKey.current ??= { key: newIdempotencyKey(), durationMs: timerRef.current?.readMs() ?? 0 }
      const { key, durationMs } = graduationKey.current
      const res = await graduateLearn(graduate.wordId, graduate.hadErrors, session, key, durationMs || undefined)
      recordStudyMutation({
        word_id: res.word_id ?? graduate.wordId,
        status: res.status ?? 'learned',
        due_at: res.due_at ?? null,
        reps: res.reps,
        lapses: res.lapses,
        sync_seq: res.sync_seq,
      })
      change(commitGraduation(state, graduate.wordId))
    }, resync)
  }

  function hint() {
    if (!state) return
    change(showHint(state))
    study.replay()
  }

  const next = detail ? advance : stage0 ? () => change(revealStage0(state)) : undefined
  const mistake = correct && state ? () => change(markMisremembered(state)) : undefined
  const choices = stage0 && entry!.item.choices.length > 1 ? entry!.item.choices : []
  useShortcuts(study.blocked || !!deckSheetWord || !!photoWord || !word, {
    ...Object.fromEntries(choices.map((choice, i) => [i + 1, () => change(chooseOption(state!, choice.word_id))])),
    ' ': next, enter: next, h: state?.phase === 'stage1_2' ? hint : undefined,
    backspace: mistake, e: mistake, r: study.replay,
  })

  if (!session || !state || !word || !entry || !attempt) return <>{study.feedback}<SessionState failed={failed} retry={reload}
    complete={state?.phase === 'complete' ? 'learn' : undefined} /></>

  return (
    <>
      <StudyTopBar completed={state.completedCount} total={state.totalCount}
        canUndo={canUndo(state)} onUndo={() => change(undo(state))}
        busy={study.busy} isFavorite={word.is_favorite}
        onFavorite={() => study.save(async () => {
          const result = await updateWordFlags(word.id, { is_favorite: !word.is_favorite })
          recordStudyMutation({
            word_id: result.word_id ?? word.id,
            status: result.status,
            is_favorite: result.is_favorite,
            sync_seq: result.sync_seq,
          })
          change(updateFavorite(state, word.id, result.is_favorite))
        }, resync)}
        onMastered={() => study.save(async () => {
          const result = await updateWordFlags(word.id, { mastered: true })
          recordStudyMutation({
            word_id: result.word_id ?? word.id,
            status: result.status ?? 'mastered',
            is_favorite: result.is_favorite,
            sync_seq: result.sync_seq,
          })
          change(commitMastered(state, word.id))
        }, resync)} />
      {detail || selfGrade ? <WordDetail key={word.id} word={word} onLookup={study.lookup}
        onAddToDeck={() => setDeckSheetWord(word)}
        onShowPhoto={() => setPhotoWord(word)}
        lit={(correct ? entry.stage + 1 : entry.stage) as Mastery} /> :
        <div key={word.id} className={scrollArea}>
          <WordHead word={word} lit={entry.stage} showArticle={!session.hide_article_before_answer} />
          {stage0 ? choices.map(choice => (
            <button key={choice.word_id} disabled={study.busy} lang="en"
              className="frost frost-strong flex min-h-16 items-center gap-3 rounded-md p-4 text-left transition-opacity hover:opacity-85 disabled:opacity-50"
              onClick={() => change(chooseOption(state, choice.word_id))}>
              <span className="w-12 shrink-0 whitespace-nowrap text-sm text-[var(--ink-muted)]">{choice.pos}</span>
              <span className="min-w-0 flex-1 text-lg font-semibold leading-snug">{choice.en}</span>
            </button>
          )) : <>
            <Context showMask example={word.examples[attempt.exampleIndex]} onLookup={study.lookup}
              hint={attempt.hintVisible ? entry.item.choices.find(c => c.word_id === word.id)?.en || word.senses[0]?.en : undefined} />
            <button type="button" aria-pressed={attempt.hintVisible} disabled={study.busy} onClick={hint}
              className="my-auto flex flex-col items-center gap-1.5 self-center text-sm font-medium text-[var(--ink-muted)] disabled:opacity-50">
              <span className="frost frost-strong grid size-12 place-items-center rounded-pill text-[var(--ink)]"><Icon name="bulb" size={22} /></span>
              Hint
            </button>
          </>}
        </div>}
      {study.feedback}
      {deckSheetWord && <AddToDeckSheet word={deckSheetWord} userId={userId} onClose={() => setDeckSheetWord(null)} />}
      {photoWord && <WordPhotoSheet word={photoWord} onClose={() => setPhotoWord(null)} />}
      <footer className="shrink-0 py-2">
        {detail ? <div className={mistake ? 'flex items-center gap-3' : undefined}>
          <button disabled={study.busy} className={primary + (mistake ? ' flex-1' : ' w-full')} onClick={advance}>Next</button>
          {mistake && <button className="px-3 text-sm font-medium text-[var(--ink-muted)] disabled:opacity-50" disabled={study.busy} onClick={mistake}>Forgot</button>}
        </div> : stage0 ? <button className={primary + ' w-full'} disabled={study.busy} onClick={next}>Show answer</button> :
          <div className="grid grid-cols-2 gap-3">
            <RatingButton disabled={study.busy} label="Know" rating="good" onClick={() => change(markKnown(state))} />
            <RatingButton disabled={study.busy} label="Don't know" rating="again" onClick={() => change(markUnknown(state))} />
          </div>}
      </footer>
    </>
  )
}
