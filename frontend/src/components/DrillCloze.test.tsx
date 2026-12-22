import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DrillClozeForm } from './DrillCloze'

afterEach(() => {
  cleanup()
})

it('supports dual separable-verb blanks, Enter focus jump, Hint, and missing particle feedback', () => {
  const onSubmit = vi.fn()
  render(
    <DrillClozeForm
      nl="Ik bel je op."
      en="I call you."
      blanks={[
        { start: 3, end: 6, answer: 'bel', kind: 'stem' },
        { start: 10, end: 12, answer: 'op', kind: 'particle' },
      ]}
      audioUrl={null}
      lemma="opbellen"
      index={0}
      replay={vi.fn()}
      onSubmit={onSubmit}
    />,
  )

  const stem = screen.getByLabelText('Verb stem')
  const particle = screen.getByLabelText('Verb particle')
  expect(screen.getByRole('button', { name: 'Check' })).toBeDisabled()

  fireEvent.change(stem, { target: { value: 'bel' } })
  fireEvent.keyDown(stem, { key: 'Enter' })
  expect(particle).toHaveFocus()

  fireEvent.click(screen.getByRole('button', { name: 'Hint' }))
  expect(screen.getByText('o _')).toBeVisible()

  fireEvent.change(particle, { target: { value: 'in' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))

  expect(onSubmit).toHaveBeenCalledWith({
    correct: false,
    hintUsed: true,
    revealed: false,
    errorCode: 'missing_particle',
  })
  expect(screen.getByText('Missed')).toBeVisible()
  expect(screen.getByText('Missing particle')).toBeVisible()
})

it('handles Show answer cleanly for a single cloze blank', () => {
  const onSubmit = vi.fn()
  render(
    <DrillClozeForm
      nl="Één café."
      en="One cafe."
      blanks={[{ start: 4, end: 8, answer: 'café', kind: 'target' }]}
      audioUrl={null}
      lemma="café"
      index={0}
      replay={vi.fn()}
      onSubmit={onSubmit}
    />,
  )

  fireEvent.click(screen.getByRole('button', { name: 'Show answer' }))
  expect(onSubmit).toHaveBeenCalledWith({
    correct: false,
    hintUsed: false,
    revealed: true,
    errorCode: 'wrong_cloze',
  })
  expect(screen.getByText('Missed')).toBeVisible()
  expect(screen.getByText('café')).toBeVisible()
})
