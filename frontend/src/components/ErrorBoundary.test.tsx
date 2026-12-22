import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ErrorBoundary } from './ErrorBoundary'

function Explode({ fail }: { fail: boolean }) {
  if (fail) throw new Error('SecretInternalCrash')
  return <p>Healthy screen</p>
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('renders inline fallback without internal error details and recovers on retry', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const onError = vi.fn()
  const onReload = vi.fn()
  let shouldFail = true

  function Controlled() {
    return <Explode fail={shouldFail} />
  }

  render(
    <ErrorBoundary variant="inline" onError={onError} onReload={onReload}>
      <Controlled />
    </ErrorBoundary>,
  )

  const alert = screen.getByRole('alert')
  expect(alert).toBeVisible()
  expect(screen.getByRole('heading', { level: 2, name: 'This screen could not load' })).toBeVisible()
  expect(alert.textContent).not.toContain('SecretInternalCrash')
  expect(alert.textContent).not.toMatch(/oops|something went wrong/i)
  expect(onError).toHaveBeenCalledTimes(1)
  expect(onError.mock.calls[0][0]).toBeInstanceOf(Error)
  expect(onError.mock.calls[0][0].message).toBe('SecretInternalCrash')

  fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
  expect(onReload).toHaveBeenCalledTimes(1)

  shouldFail = false
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(screen.getByText('Healthy screen')).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('renders fullscreen fallback using 100dvh and calls reload and home handlers', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const onReload = vi.fn()
  const onHome = vi.fn()

  render(
    <ErrorBoundary variant="fullscreen" onReload={onReload} onHome={onHome}>
      <Explode fail />
    </ErrorBoundary>,
  )

  const main = screen.getByRole('main')
  expect(main.className).toContain('h-[100dvh]')
  expect(main.className).not.toMatch(/\b\d+vh\b/)
  expect(screen.getByRole('heading', { level: 1, name: 'This screen could not load' })).toBeVisible()
  expect(screen.getByRole('alert').textContent).not.toContain('SecretInternalCrash')

  fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
  fireEvent.click(screen.getByRole('button', { name: 'Home' }))
  expect(onReload).toHaveBeenCalledTimes(1)
  expect(onHome).toHaveBeenCalledTimes(1)
})

it('resets automatically when resetKey changes', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { rerender } = render(
    <ErrorBoundary variant="inline" resetKey="/library">
      <Explode fail />
    </ErrorBoundary>,
  )

  expect(screen.getByRole('alert')).toBeVisible()
  rerender(
    <ErrorBoundary variant="inline" resetKey="/me">
      <Explode fail={false} />
    </ErrorBoundary>,
  )

  expect(screen.getByText('Healthy screen')).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})
