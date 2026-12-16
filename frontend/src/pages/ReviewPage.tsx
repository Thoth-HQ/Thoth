import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ApiError, newIdempotencyKey, submitReview } from '../api/client'
import { AddToDeckSheet } from '../components/AddToDeckSheet'
import { useLoad } from '../components/LoadState'
import { Context, primary, RatingButton, SessionState, useShortcuts, useStudy } from '../components/StudySession'
import { StudyTopBar } from '../components/StudyTopBar'
import { scrollArea, WordDetail, WordHead } from '../components/WordDetail'
import { collectItemAudioUrls, getReviewSessionCached, invalidateStudyCache, peekReviewSession, recordStudyMutation, warmAudio } from '../session/cache'
import type { ReviewIntervals, ReviewItem, ReviewRating, Word } from '../types/api'

const ratings = [['good', 'Good'], ['hard', 'Hard'], ['again', 'Again']] as const

export function ReviewPage({ userId }: { userId?: number } = {}) {
  const [params] = useSearchParams()
  const id = Number(params.get('deck_id'))
  const deckId = Number.isSafeInteger(id) && id > 0 ? id : undefined
  return <ReviewSession key={deckId} deckId={deckId} userId={userId} />
}

function ReviewSession({ deckId, userId }: { deckId?: number; userId?: number }) {
  const load = useCallback(async () => {
    try {
      return await getReviewSessionCached(deckId)
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null
      throw error
    }
  }, [deckId])
  const { data: session = peekReviewSession(deckId), failed, retry } = useLoad(load)
  const [remaining, setRemaining] = useState<ReviewItem[]>()
  const [revealed, setRevealed] = useState(false)
  const queue = remaining ?? session?.items
  const item = queue?.[0]
  const word = item?.word
  const study = useStudy(word, revealed)
  const pending = useRef<{ rating: ReviewRating; key: string } | null>(null)
  const [deckSheetWord, setDeckSheetWord] = useState<Word | null>(null)

  useEffect(() => {
    if (queue) warmAudio(collectItemAudioUrls(queue.slice(0, 3).map(item => item.word)))
  }, [queue])

  function reload() {
    invalidateStudyCache()
    retry()
  }

  function advance(retest?: ReviewIntervals) {
    if (!queue || !item) return
    invalidateStudyCache()
    pending.current = null
    const next = queue.slice(1)
    if (retest) next.splice(3 + Math.floor(Math.random() * 3), 0, { ...item, intervals: retest })
    setRemaining(next)
    study.setNotice(retest ? 'Will repeat shortly' : '')
    setRevealed(false)
  }

  function skipReviewed() {
    advance()
    study.setNotice('Updated on another device')
  }

  function rate(rating: ReviewRating) {
    if (!item || !revealed) return
    void study.save(async () => {
      if (pending.current?.rating !== rating) pending.current = { rating, key: newIdempotencyKey() }
      const res = await submitReview(item.word.id, rating, pending.current.key)
      recordStudyMutation({
        word_id: res.word_id ?? item.word.id,
        status: res.status ?? item.word.status,
        due_at: res.due_at ?? null,
        reps: res.reps,
        lapses: res.lapses,
        sync_seq: res.sync_seq,
      })
      if (res.already_reviewed) return skipReviewed()
      advance(rating === 'again' ? res.intervals ?? item.intervals : undefined)
    }, skipReviewed)
  }

  function reveal() {
    study.clearError()
    study.setNotice('')
    setRevealed(true)
  }

  useShortcuts(study.blocked || !!deckSheetWord || !word, {
    ' ': revealed ? undefined : reveal, r: study.replay,
    '1': () => rate('good'), '2': () => rate('hard'), '3': () => rate('again'),
  })

  if (session === null) return <section className="my-auto flex flex-col items-center gap-3">
    <h1 className="text-xl font-semibold">Deck not found</h1>
    <Link to="/stats" className="inline-flex items-center underline">Back to My Study</Link>
  </section>
  if (!session || !queue || !item || !word) return <>{study.feedback}<SessionState failed={failed} retry={reload} complete={session && 'review'} /></>

  return (
    <>
      <StudyTopBar completed={session.items.length - queue.length} total={session.items.length}
        {...study.flags(word, value => {
          invalidateStudyCache()
          const next = queue.slice()
          next[0] = { ...item, word: { ...word, is_favorite: value } }
          setRemaining(next)
        }, advance)} />
      {revealed ? <WordDetail word={word} onLookup={study.lookup} onAddToDeck={() => setDeckSheetWord(word)} /> :
        <div className={scrollArea}>
          <WordHead word={word} />
          {word.examples[0] && <Context example={word.examples[0]} onLookup={study.lookup} />}
        </div>}
      {study.feedback}
      {deckSheetWord && <AddToDeckSheet word={deckSheetWord} userId={userId} onClose={() => setDeckSheetWord(null)} />}
      <footer className="shrink-0 py-2">
        {revealed ? <div className="grid grid-cols-3 gap-2">
          {ratings.map(([rating, label]) => <RatingButton key={rating} rating={rating} label={label}
            disabled={study.busy} interval={item.intervals[rating].label} onClick={() => rate(rating)} />)}
        </div> : <button disabled={study.busy} className={primary + ' w-full'} onClick={reveal}>Show answer</button>}
      </footer>
    </>
  )
}
