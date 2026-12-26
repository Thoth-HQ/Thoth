import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { updatePreferences } from '../session/preferences'
import { Senses } from '../components/WordDetail'
import { pickText, useT } from './messages'

afterEach(() => {
  cleanup()
  updatePreferences({ language: 'en' })
})

it('switches labels and glosses together while keeping Dutch text', () => {
  function Probe() {
    const t = useT()
    return <><h1>{t('Library')}</h1><Senses senses={[
      { pos: 'noun', article: 'het', nl: 'voedsel', en: 'food', zh: '食物', is_reflexive: false },
      { pos: 'verb', article: null, nl: 'opeten', en: 'eat', is_reflexive: false },
    ]} /></>
  }
  render(<Probe />)
  expect(screen.getByText('Library')).toBeTruthy()
  expect(screen.getByText('food')).toBeTruthy()
  act(() => { updatePreferences({ language: 'zh' }) })
  expect(screen.getByText('词库')).toBeTruthy()
  expect(screen.getByText('食物')).toBeTruthy()
  expect(screen.getByText('voedsel')).toBeTruthy()
  expect(screen.getByText('eat')).toBeTruthy()
  act(() => { updatePreferences({ language: 'en' }) })
  expect(screen.getByText('food')).toBeTruthy()
})

it('falls back for absent or blank translations', () => {
  for (const value of [undefined, null, '', '  ']) expect(pickText('zh', 'food', value)).toBe('food')
  expect(pickText('en', 'food', '食物')).toBe('food')
})
