import { afterEach, expect, it, vi } from 'vitest'
import { createStudyTimer } from './timer'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function clock(hidden = false) {
  let time = 0
  const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden)
  const timer = createStudyTimer(() => time)
  return {
    timer,
    advance(ms: number) { time += ms },
    hide(value: boolean) {
      visibility.mockReturnValue(value)
      document.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

it('counts only visible intervals and ignores repeated events', () => {
  const { timer, advance, hide } = clock()
  advance(110)
  hide(false)
  advance(30)
  hide(true)
  advance(900_000)
  hide(true)
  expect(timer.readMs()).toBe(140)
  hide(false)
  advance(15.7)
  expect(timer.readMs()).toBe(156)
  timer.dispose()
})

it('starts paused on a hidden page and resets both paused and running timers', () => {
  const { timer, advance, hide } = clock(true)
  advance(100)
  expect(timer.readMs()).toBe(0)
  hide(false)
  advance(50)
  timer.reset()
  advance(10)
  expect(timer.readMs()).toBe(10)
  hide(true)
  timer.reset()
  advance(20)
  hide(false)
  advance(30)
  expect(timer.readMs()).toBe(30)
  timer.dispose()
})

it('clamps negative and excessive durations even without a document', () => {
  vi.stubGlobal('document', undefined)
  let time = 100
  const timer = createStudyTimer(() => time)
  time = 50
  expect(timer.readMs()).toBe(0)
  time = 700_000
  expect(timer.readMs()).toBe(600_000)
  timer.reset()
  expect(timer.readMs()).toBe(0)
  timer.dispose()
})

it('detaches the visibility listener and stops counting on disposal', () => {
  const remove = vi.spyOn(document, 'removeEventListener')
  const { timer, advance, hide } = clock()
  advance(50)
  timer.dispose()
  expect(remove).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
  hide(false)
  advance(50)
  expect(timer.readMs()).toBe(50)
  timer.dispose()
})
