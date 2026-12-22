import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { audioPlayer } from '../audio/player'
import { checkSpelling } from '../session/spelling'
import * as timers from '../session/timer'
import { DrillSession, type DrillAttempt, type DrillCardProps } from './DrillSession'
import { DrillTypingForm } from './DrillTyping'

const items = ['huis', 'fiets', 'deur'].map((lemma, id) => ({
  id, lemma, variants: [], article: null, audio_word_url: null,
}))
type Item = typeof items[number]
const request = vi.fn<typeof fetch>()

function ChoiceCard({ item, answer, inFeedback }: DrillCardProps<Item>) {
  if (inFeedback) return <p>Feedback</p>
  return (
    <>
      <h1>{item.lemma}</h1>
      <button onClick={() => answer({ correct: true, hintUsed: false, revealed: false }, 'advance')}>Right</button>
      <button onClick={() => answer({ correct: false, hintUsed: false, revealed: false, errorCode: 'wrong_article' })}>Wrong</button>
    </>
  )
}

function TypingCard(session: DrillCardProps<Item>) {
  return (
    <DrillTypingForm session={session} word={session.item} target={session.item.lemma}
      inputLabel="Word" placeholder="Word" check={checkSpelling} errorCode="wrong_spelling"
      expectedLabel="Spelling" heading={session.item.lemma}>
      Type a word
    </DrillTypingForm>
  )
}

function mount(props: Partial<ComponentProps<typeof DrillSession<Item>>> = {}) {
  render(
    <MemoryRouter>
      <DrillSession<Item> userId={1} exerciseType="choice" title="Test" emptyTitle="No cards" missedHeading="Missed"
        sampleLocal={() => items} fetchRemote={async () => items} getWordId={item => item.id}
        getLemma={item => item.lemma} getAudioUrl={item => item.audio_word_url}
        renderMissedContent={item => item.lemma} Card={ChoiceCard} {...props} />
    </MemoryRouter>,
  )
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

function elapse(ms: number) {
  act(() => { vi.advanceTimersByTime(ms) })
}

beforeEach(() => {
  request.mockReset().mockImplementation(async () => Response.json({ recorded: true }))
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('localStorage', { getItem: () => null })
  vi.spyOn(audioPlayer, 'unlock').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('retries only misses with a new countdown, score, streak, duration and finish key', () => {
  vi.useFakeTimers()
  const sampleLocal = vi.fn(() => items)
  mount({ countdownMs: 30_000, sampleLocal })
  elapse(2200)
  click('Right')
  click('Right')
  expect(screen.getByText('2x')).toBeVisible()
  click('Wrong')
  click('Finish')
  expect(screen.getByText('Best streak 2')).toBeVisible()
  expect(screen.getByRole('heading', { name: '2 / 3' })).toBeVisible()

  click('Practice 1 again')
  expect(sampleLocal).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('heading', { name: 'deur' })).toBeVisible()
  expect(screen.getByText('30s')).toBeVisible()
  expect(screen.getByText('0/0')).toBeVisible()
  elapse(800)
  click('Right')
  expect(screen.getByRole('heading', { name: '1 / 1' })).toBeVisible()
  expect(screen.getByText('Best streak 1')).toBeVisible()
  expect(screen.queryByText(/Practice \d+ again/)).toBeNull()

  expect(request).toHaveBeenCalledTimes(2)
  const [first, second] = request.mock.calls.map(([url, init]) => {
    expect(url).toBe('/api/practice/sprint/finish')
    const key = new Headers(init?.headers).get('Idempotency-Key')
    expect(key).toBeTruthy()
    return { key, body: JSON.parse(String(init?.body)) }
  })
  expect(first.body).toEqual({ total: 3, correct: 2, duration_ms: 2200 })
  expect(second.body).toEqual({ total: 1, correct: 1, duration_ms: 800 })
  expect(second.key).not.toBe(first.key)
})

it('deduplicates misses and resamples the full set on Play again, even after another miss', () => {
  const sampleLocal = vi.fn(() => items).mockReturnValueOnce([items[1], items[1]])
  mount({ sampleLocal })
  click('Wrong')
  click('Next')
  click('Wrong')
  click('Finish')
  click('Practice 1 again')
  expect(screen.getByText('1 / 1')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'fiets' })).toBeVisible()
  click('Wrong')
  click('Finish')
  click('Play again')
  expect(sampleLocal).toHaveBeenCalledTimes(2)
  expect(sampleLocal).toHaveBeenLastCalledWith(1)
  expect(screen.getByText('1 / 3')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'huis' })).toBeVisible()
  expect(screen.getByText('0/0')).toBeVisible()
})

it('reports correct, hinted wrong, and revealed attempts with only prompt time', () => {
  vi.useFakeTimers()
  const onAttempt = vi.fn<(attempt: DrillAttempt<Item>) => void>()
  mount({ onAttempt, exerciseType: 'typing', Card: TypingCard })
  elapse(600)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'huis' } })
  click('Check')
  elapse(1200)
  click('Next')
  click('Hint')
  elapse(900)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'fies' } })
  click('Check')
  elapse(500)
  click('Next')
  elapse(300)
  click('Show answer')
  click('Finish')
  expect(onAttempt.mock.calls.map(([attempt]) => attempt)).toEqual([
    { item: items[0], wordId: 0, exerciseType: 'typing', correct: true, hintUsed: false, revealed: false, durationMs: 600 },
    { item: items[1], wordId: 1, exerciseType: 'typing', correct: false, hintUsed: true, revealed: false, errorCode: 'wrong_spelling', durationMs: 900 },
    { item: items[2], wordId: 2, exerciseType: 'typing', correct: false, hintUsed: false, revealed: true, errorCode: 'wrong_spelling', durationMs: 300 },
  ])
  expect(JSON.parse(String(request.mock.calls[0][1]?.body)).duration_ms).toBe(3500)
})

it('tracks consecutive immediate choices independently without consuming feedback time', () => {
  vi.useFakeTimers()
  const onAttempt = vi.fn<(attempt: DrillAttempt<Item>) => void>()
  mount({ onAttempt })
  elapse(400)
  click('Right')
  elapse(250)
  click('Wrong')
  elapse(800)
  click('Next')
  elapse(350)
  click('Right')
  expect(onAttempt.mock.calls.map(([attempt]) => attempt.durationMs)).toEqual([400, 250, 350])
  expect(onAttempt.mock.calls[1][0]).toMatchObject({ exerciseType: 'choice', wordId: 1, errorCode: 'wrong_article' })
})

it('reads the study timer only at first finish without a per-item listener', () => {
  const now = vi.fn<() => number>().mockReturnValueOnce(1000).mockReturnValueOnce(3500).mockReturnValue(9000)
  const createTimer = timers.createStudyTimer
  vi.spyOn(timers, 'createStudyTimer').mockImplementation(() => createTimer(now))
  mount()
  click('Wrong')
  click('Next')
  click('Right')
  click('Right')
  expect(JSON.parse(String(request.mock.calls[0][1]?.body)).duration_ms).toBe(2500)
  expect(now).toHaveBeenCalledTimes(2)
})

it('shows a remote failure, retries loading, and refetches an empty full round', async () => {
  const fetchRemote = vi.fn<() => Promise<Item[]>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce([items[0]])
    .mockResolvedValueOnce([])
  mount({ sampleLocal: () => null, fetchRemote })
  expect(screen.getByRole('status')).toHaveTextContent('Loading')
  expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load')
  expect(screen.getByRole('link', { name: 'Back to Practice' })).toHaveAttribute('href', '/practice')
  click('Retry')
  await screen.findByRole('heading', { name: 'huis' })
  click('Right')
  click('Play again')
  expect(await screen.findByRole('heading', { name: 'No cards' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Back to Practice' })).toHaveAttribute('href', '/practice')
  expect(fetchRemote).toHaveBeenCalledTimes(3)
})

it('pauses the countdown during feedback and while hidden, then finishes at zero', () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  mount({ countdownMs: 6000 })
  elapse(1000)
  expect(screen.getByText('5s')).toHaveClass('text-[var(--accent-terracotta)]')
  click('Wrong')
  elapse(8000)
  expect(screen.getByText('5s')).toBeVisible()
  click('Next')
  hidden.mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  elapse(7000)
  expect(screen.getByText('5s')).toBeVisible()
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  elapse(4900)
  expect(screen.getByText('1s')).toBeVisible()
  expect(request).not.toHaveBeenCalled()
  elapse(100)
  expect(screen.getByRole('heading', { name: '0 / 1' })).toBeVisible()
  expect(request).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(request.mock.calls[0][1]?.body)).duration_ms).toBe(14000)
})

it('does not save a timed-out round with zero answers', () => {
  vi.useFakeTimers()
  mount({ countdownMs: 500 })
  elapse(500)
  expect(screen.getByRole('heading', { name: '0 / 0' })).toBeVisible()
  expect(request).not.toHaveBeenCalled()
})

it('supports null word ids, custom item keys, skipSprintFinish, and custom back links', () => {
  const rows = [
    { key: 'a', lemma: 'één', audio_word_url: null },
    { key: 'b', lemma: 'café', audio_word_url: null },
  ]
  const onAttempt = vi.fn()
  render(
    <MemoryRouter>
      <DrillSession
        userId={1}
        exerciseType="cloze"
        title="Cloze"
        emptyTitle="Empty"
        missedHeading="Missed"
        backTo="/library?view=sentences"
        backLabel="Back to Sentences"
        skipSprintFinish
        sampleLocal={() => rows}
        fetchRemote={async () => rows}
        getWordId={() => null}
        getItemKey={row => row.key}
        getLemma={row => row.lemma}
        getAudioUrl={() => null}
        renderMissedContent={row => row.lemma}
        onAttempt={onAttempt}
        Card={({ item, answer, inFeedback, starButton }) => inFeedback
          ? <p>Done</p>
          : <>
              {starButton}
              <h1>{item.lemma}</h1>
              <button onClick={() => answer({ correct: false, hintUsed: false, revealed: false, errorCode: 'wrong_cloze' })}>Miss</button>
            </>}
      />
    </MemoryRouter>,
  )
  expect(screen.getAllByRole('link', { name: 'Back to Sentences' }).every(el => el.getAttribute('href') === '/library?view=sentences')).toBe(true)
  expect(screen.queryByRole('button', { name: /Star/ })).toBeNull()
  click('Miss')
  click('Next')
  click('Miss')
  click('Finish')
  expect(screen.getByRole('heading', { name: '0 / 2' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Practice 2 again' })).toBeVisible()
  expect(screen.getAllByRole('link', { name: 'Back to Sentences' }).every(el => el.getAttribute('href') === '/library?view=sentences')).toBe(true)
  expect(request).not.toHaveBeenCalled()
  expect(onAttempt).toHaveBeenCalledTimes(2)
  expect(onAttempt.mock.calls[0][0].wordId).toBeNull()
})
