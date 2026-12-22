import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getGrammarPack } from '../session/grammar'
import { DrillTokenOrderForm } from './DrillTokenOrder'

afterEach(() => {
  cleanup()
})

it('assembles, removes, clears, hints, and checks token order sentences', () => {
  const item = getGrammarPack('v2').items[0]
  const onSubmit = vi.fn()
  render(<DrillTokenOrderForm item={item} onSubmit={onSubmit} />)

  expect(screen.getByText('Morgen')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Check' })).toBeDisabled()

  const bank = within(screen.getByRole('group', { name: 'Available words' }))
  fireEvent.click(bank.getByRole('button', { name: 'ik' }))
  expect(bank.getByRole('button', { name: 'ik' })).toBeDisabled()

  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
  expect(bank.getByRole('button', { name: 'ik' })).toBeEnabled()

  fireEvent.click(bank.getByRole('button', { name: 'ik' }))
  fireEvent.click(screen.getByRole('button', { name: 'Hint' }))
  expect(screen.getByRole('button', { name: 'Remove ga' })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Remove ik' })).toBeNull()

  fireEvent.click(bank.getByRole('button', { name: 'ik' }))
  fireEvent.click(bank.getByRole('button', { name: 'naar' }))
  fireEvent.click(bank.getByRole('button', { name: 'Amsterdam' }))
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))

  expect(onSubmit).toHaveBeenCalledWith({
    correct: true,
    hintUsed: true,
    revealed: false,
    errorCode: undefined,
  })
  expect(screen.getByText('Correct')).toBeVisible()
  expect(screen.getByText('Morgen ga ik naar Amsterdam.')).toBeVisible()
})

it('shows specific diagnostic feedback on wrong order and handles Show answer', () => {
  const item = getGrammarPack('v2').items[0]
  const onSubmit = vi.fn()
  const { unmount } = render(<DrillTokenOrderForm item={item} onSubmit={onSubmit} />)

  const bank = within(screen.getByRole('group', { name: 'Available words' }))
  for (const token of ['ik', 'ga', 'naar', 'Amsterdam']) {
    fireEvent.click(bank.getByRole('button', { name: token }))
  }
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))

  expect(onSubmit).toHaveBeenCalledWith({
    correct: false,
    hintUsed: false,
    revealed: false,
    errorCode: 'v2_order',
  })
  expect(screen.getByText('Missed')).toBeVisible()
  expect(screen.getByText('Verb stays in second position')).toBeVisible()
  expect(screen.getByText('Morgen ik ga naar Amsterdam.')).toBeVisible()
  unmount()

  const onReveal = vi.fn()
  render(<DrillTokenOrderForm item={item} onSubmit={onReveal} />)
  fireEvent.click(screen.getByRole('button', { name: 'Show answer' }))
  expect(onReveal).toHaveBeenCalledWith({
    correct: false,
    hintUsed: false,
    revealed: true,
    errorCode: 'v2_order',
  })
  expect(screen.getByText('Morgen ga ik naar Amsterdam.')).toBeVisible()
})
