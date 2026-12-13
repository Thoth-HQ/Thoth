import { expect, it, vi } from 'vitest'
import { createAudioPlayer } from './player'

function setup() {
  const element = {
    src: '', currentTime: 9, ended: false, error: null as MediaError | null,
    onended: null as (() => void) | null, onerror: null as (() => void) | null,
    pause: vi.fn(), play: vi.fn(async () => {}),
  }
  const factory = vi.fn(() => element as unknown as HTMLAudioElement)
  const player = createAudioPlayer(factory)
  return { element, factory, player }
}

const idle = { status: 'idle', currentUrl: null }

it.each(['AbortError', 'NotAllowedError'])('unlocks synchronously and ignores %s', async name => {
  const { element, factory, player } = setup()
  element.play.mockRejectedValueOnce(new DOMException('', name))
  player.unlock()
  expect(element.src).toMatch(/^data:audio\/wav;base64,UklGR/)
  expect(element.play).toHaveBeenCalledOnce()
  expect(player.getState()).toEqual(idle)
  await player.play('one')
  element.currentTime = 3
  await player.play('two')
  expect(factory).toHaveBeenCalledOnce()
  expect(element.pause).toHaveBeenCalledTimes(2)
  expect(element.currentTime).toBe(0)
  expect(element.src).toBe('two')
  expect(player.getState()).toEqual({ status: 'playing', currentUrl: 'two' })
})

it.each([['NotAllowedError', 'blocked'], ['NotSupportedError', 'error']])('reports %s and allows retry', async (name, status) => {
  const { element, player } = setup()
  element.play.mockRejectedValueOnce(new DOMException('', name))
  await player.play('url')
  expect(player.getState()).toEqual({ status, currentUrl: 'url' })
  await player.play('url')
  expect(player.getState().status).toBe('playing')
  element.error = {} as MediaError
  element.onerror!()
  expect(player.getState()).toEqual({ status: 'error', currentUrl: 'url' })
})

it('publishes playing and ended, then stops notifying after unsubscribe', async () => {
  const { element, player } = setup()
  const listener = vi.fn()
  const unsubscribe = player.subscribe(listener)
  await player.play('url')
  expect(listener).toHaveBeenCalledWith({ status: 'playing', currentUrl: 'url' })
  element.ended = true
  element.onended!()
  expect(listener).toHaveBeenLastCalledWith(idle)
  unsubscribe()
  await player.play('next')
  player.stop()
  expect(player.getState()).toEqual(idle)
  expect(listener).toHaveBeenCalledTimes(2)
})

it('rejects stale callbacks and queued media events during rapid switches', async () => {
  const { element, player } = setup()
  let reject!: (reason: Error) => void
  element.play.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  const old = player.play('one')
  const ended = element.onended!
  const error = element.onerror!
  await player.play('two')
  element.onended!()
  element.onerror!()
  element.ended = true
  element.error = {} as MediaError
  ended()
  error()
  reject(new DOMException('', 'NotAllowedError'))
  await old
  expect(player.getState()).toEqual({ status: 'playing', currentUrl: 'two' })
})

it('ignores a pending play completing after stop', async () => {
  const { player } = setup()
  await player.play('previous')
  const pending = player.play('one')
  expect(player.getState()).toEqual(idle)
  player.stop()
  await pending
  expect(player.getState()).toEqual(idle)
})
