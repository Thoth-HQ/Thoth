import { useEffect, useMemo, useRef, useState } from 'react'
import { graduateLearn, newIdempotencyKey } from '../api/client'
import { Icon } from '../components/Icons'
import { useLoad } from '../components/LoadState'
import type { Mastery } from '../components/MasteryDots'
import { Context, primary, RatingButton, SessionState, useShortcuts, useStudy } from '../components/StudySession'
import { StudyTopBar } from '../components/StudyTopBar'
import { scrollArea, WordDetail, WordHead } from '../components/WordDetail'
import { collectItemAudioUrls, getLearnSessionCached, invalidateStudyCache, peekLearnSession, warmAudio } from '../session/cache'
import {
  advanceDetail, canUndo, chooseOption, commitGraduation, commitMastered, initLearnSession,
  markKnown, markMisremembered, markUnknown, revealStage0, showHint, undo, updateFavorite, type LearnState,
} from '../session/learnMachine'

export function LearnPage() {
  const { data: session = peekLearnSession(), setData, failed, retry } = useLoad(getLearnSessionCached)
  const [progress, setProgress] = useState<LearnState>()
  const state = useMemo(() => progress ?? (session && initLearnSession(session.items)), [progress, session])
  const entry = state?.queue[0]
  const attempt = state?.currentAttempt
  const word = entry?.item.word
  const detail = state?.phase === 'detail'
  const stage0 = state?.phase === 'stage0'
  const correct = attempt?.outcome === 'correct'
  const study = useStudy(word, detail)
  const graduationKey = useRef<string | null>(null)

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

  function advance() {
    if (!state) return
    const result = advanceDetail(state)
    const { graduate } = result
    if (!graduate) return change(result.state)
    void study.save(async () => {
      graduationKey.current ??= newIdempotencyKey()
      await graduateLearn(graduate.wordId, graduate.hadErrors, graduationKey.current)
      invalidateStudyCache()
      change(commitGraduation(state, graduate.wordId))
    }, async () => {
      invalidateStudyCache()
      graduationKey.current = null
      study.setNotice('学习队列已更新，正在重新同步')
      try {
        setData(await getLearnSessionCached())
        setProgress(undefined)
        study.setNotice('学习队列已同步')
      } catch {
        study.setNotice('')
        reload()
      }
    })
  }

  function hint() {
    if (!state) return
    change(showHint(state))
    study.replay()
  }

  const next = detail ? advance : stage0 ? () => change(revealStage0(state)) : undefined
  const mistake = correct && state ? () => change(markMisremembered(state)) : undefined
  const choices = stage0 ? entry!.item.choices : []
  useShortcuts(study.blocked || !word, {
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
        {...study.flags(word, value => {
          invalidateStudyCache()
          change(updateFavorite(state, word.id, value))
        }, () => {
          invalidateStudyCache()
          change(commitMastered(state, word.id))
        })} />
      {detail ? <WordDetail key={word.id} word={word} onLookup={study.lookup}
        lit={(correct ? entry.stage + 1 : entry.stage) as Mastery} /> :
        <div key={word.id} className={scrollArea}>
          <WordHead word={word} lit={entry.stage} showArticle={stage0 && !session.hide_article_before_answer} />
          {stage0 ? choices.map(choice => (
            <button key={choice.word_id} disabled={study.busy} lang="en"
              className="frost flex min-h-20 items-center gap-3 rounded-md p-4 text-left transition-opacity hover:opacity-80 disabled:opacity-50"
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
              提示一下
            </button>
          </>}
        </div>}
      {study.feedback}
      <footer className="shrink-0 py-2">
        {detail ? <div className={mistake ? 'flex items-center gap-3' : undefined}>
          <button disabled={study.busy} className={primary + (mistake ? ' flex-1' : ' w-full')} onClick={advance}>下一词</button>
          {mistake && <button className="px-3 text-sm font-medium text-[var(--ink-muted)] disabled:opacity-50" disabled={study.busy} onClick={mistake}>记错了</button>}
        </div> : stage0 ? <button className={primary + ' w-full'} disabled={study.busy} onClick={next}>看答案</button> :
          <div className="grid grid-cols-2 gap-3">
            <RatingButton disabled={study.busy} label="认识" rating="good" onClick={() => change(markKnown(state))} />
            <RatingButton disabled={study.busy} label="不认识" rating="again" onClick={() => change(markUnknown(state))} />
          </div>}
      </footer>
    </>
  )
}
