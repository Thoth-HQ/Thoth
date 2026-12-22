import { expect, it } from 'vitest'
import { FEATURE_MODULES, getPracticeGroups, getRouteFeature, isPaperPath, isSessionPath, PRIMARY_NAV } from './registry'

it('orders the four destinations and maps each to its registered page', () => {
  expect(PRIMARY_NAV.map(item => [item.label, item.path])).toEqual([
    ['Home', '/'], ['Practice', '/practice'], ['Library', '/library'], ['Me', '/me'],
  ])
  for (const item of PRIMARY_NAV) {
    expect(getRouteFeature(item.path)?.section).toBe(item.section)
    expect(isSessionPath(item.path)).toBe(false)
    expect(isPaperPath(item.path)).toBe(item.section !== 'home')
  }
  expect(getRouteFeature('/')?.surface).toBe('glass-sharp')
})

it('matches only registered sessions, including trailing slashes', () => {
  for (const path of ['/learn', '/review', '/practice/articles', '/practice/spelling', '/practice/verbs', '/practice/cloze', '/practice/mistakes', '/practice/grammar/v2', '/practice/grammar/separable', '/practice/audio/']) {
    expect(getRouteFeature(path)?.surface).toBe('glass-soft')
    expect(isSessionPath(path)).toBe(true)
    expect(isPaperPath(path)).toBe(false)
  }
  expect(getRouteFeature('/practice/unknown')).toBeUndefined()
  expect(isSessionPath('/practice/unknown')).toBe(false)
  expect(isPaperPath('/practice/unknown')).toBe(false)
})

it('groups activities in display order and omits empty groups', () => {
  expect(getPracticeGroups().map(({ id, label, items }) => [id, label, items.map(item => item.label)])).toEqual([
    ['vocabulary', 'Vocabulary', ['de/het Sprint', 'Spelling', 'Verbs', 'Sentence Cloze', 'Weak words']],
    ['grammar', 'Grammar', ['Word order', 'Separable verbs']],
    ['listening', 'Listening', ['Audio Walk']],
  ])
})

it('registers each page once and reuses review for the weak words link', () => {
  const routes = FEATURE_MODULES.flatMap(item => item.routePath ? [item.routePath] : [])
  expect(routes).toHaveLength(14)
  expect(new Set(routes).size).toBe(routes.length)
  expect(FEATURE_MODULES.filter(item => !item.Page)).toEqual([
    expect.objectContaining({ id: 'practice-weak', path: '/review?mode=weak', badgeKey: 'weak' }),
  ])
  expect(getRouteFeature('/review')?.id).toBe('review')
})
