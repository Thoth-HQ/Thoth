import { useCallback, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ApiError, getReviewSession, newIdempotencyKey, submitReview } from '../api/client'
import { useLoad } from '../components/LoadState'
import { Context, primary, RatingButton, SessionState, useShortcuts, useStudy } from '../components/StudySession'
import { StudyTopBar } from '../components/StudyTopBar'
import { scrollArea, WordDetail, WordHead } from '../components/WordDetail'
import type { ReviewIntervals, ReviewRating } from '../types/api'

const ratings = [['good', '认识'], ['hard', '模糊'], ['again', '忘记']] as const

export function ReviewPage() {
  const [params] = useSearchParams()
  const id = Number(params.get('deck_id'))
  const deckId = Number.isSafeInteger(id) && id > 0 ? id : undefined
  return <ReviewSession key={deckId} deckId={deckId} />
}

function ReviewSession({ deckId }: { deckId?: number }) {
  const load = useCallback(async () => {
    try {
      const { items } = await getReviewSession(deckId)
      return { queue: items, total: items.length }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null
      throw error
    }
  }, [deckId])
  const { data, setData, failed, retry } = useLoad(load)
  const [revealed, setRevealed] = useState(false)
  const item = data?.queue[0]
  const word = item?.word
  const study = useStudy(word, revealed)
  const pending = useRef<{ rating: ReviewRating; key: string } | null>(null)

  function advance(retest?: ReviewIntervals) {
    if (!data || !item) return
    pending.current = null
    const queue = data.queue.slice(1)
    if (retest) queue.splice(3 + Math.floor(Math.random() * 3), 0, { ...item, intervals: retest })
    setData({ ...data, queue })
    study.setNotice(retest ? '稍后将再次复习该词' : '')
    setRevealed(false)
  }

  function skipReviewed() {
    advance()
    study.setNotice('该词状态已在其他设备更新')
  }

  function rate(rating: ReviewRating) {
    if (!item || !revealed) return
    void study.save(async () => {
      if (pending.current?.rating !== rating) pending.current = { rating, key: newIdempotencyKey() }
      const res = await submitReview(item.word.id, rating, pending.current.key)
      if (res.already_reviewed) return skipReviewed()
      advance(rating === 'again' ? res.intervals ?? item.intervals : undefined)
    }, skipReviewed)
  }

  function reveal() {
    study.clearError()
    study.setNotice('')
    setRevealed(true)
  }

  useShortcuts(study.blocked || !word, {
    ' ': revealed ? undefined : reveal, r: study.replay,
    '1': () => rate('good'), '2': () => rate('hard'), '3': () => rate('again'),
  })

  if (data === null) return <section className="my-auto flex flex-col items-center gap-3">
    <h1 className="text-xl font-semibold">未找到该词书</h1>
    <Link to="/decks" className="inline-flex items-center underline">返回词书</Link>
  </section>
  if (!data || !item || !word) return <>{study.feedback}<SessionState failed={failed} retry={retry} complete={data && 'review'} /></>

  return (
    <>
      <StudyTopBar completed={data.total - data.queue.length} total={data.total}
        {...study.flags(word, value => {
          const queue = data.queue.slice()
          queue[0] = { ...item, word: { ...word, is_favorite: value } }
          setData({ ...data, queue })
        }, advance)} />
      {revealed ? <WordDetail word={word} onLookup={study.lookup} /> :
        <div className={scrollArea}>
          <WordHead word={word} />
          {word.examples[0] && <Context example={word.examples[0]} onLookup={study.lookup} />}
        </div>}
      {study.feedback}
      <footer className="shrink-0 py-2">
        {revealed ? <div className="grid grid-cols-3 gap-2">
          {ratings.map(([rating, label]) => <RatingButton key={rating} rating={rating} label={label}
            disabled={study.busy} interval={item.intervals[rating].label} onClick={() => rate(rating)} />)}
        </div> : <button disabled={study.busy} className={primary + ' w-full'} onClick={reveal}>看答案</button>}
      </footer>
    </>
  )
}
