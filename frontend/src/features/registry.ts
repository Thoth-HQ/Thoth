import { lazy, type ComponentType } from 'react'
import { matchPath } from 'react-router-dom'
import type { IconName } from '../components/Icons'
import type { User } from '../types/api'

export type NavSection = 'home' | 'practice' | 'library' | 'me'
export type PracticeGroup = 'vocabulary' | 'grammar' | 'listening'
export type FeatureSurface = 'glass-sharp' | 'glass-soft' | 'paper'
export type PrimaryNavItem = { section: NavSection; path: string; label: string; icon: IconName; end?: boolean }
export type FeaturePageProps = { user: User; userId: number; onLogout: () => void }

export const PRIMARY_NAV: readonly PrimaryNavItem[] = [
  { section: 'home', path: '/', label: 'Home', icon: 'home', end: true },
  { section: 'practice', path: '/practice', label: 'Practice', icon: 'practice' },
  { section: 'library', path: '/library', label: 'Library', icon: 'library' },
  { section: 'me', path: '/me', label: 'Me', icon: 'me' },
]

type Feature = {
  id: string
  section: NavSection
  surface: FeatureSurface
  inSession: boolean
}

type PageRoute = { routePath: string; Page: ComponentType<FeaturePageProps> }
type PracticeLink = { routePath?: never; Page?: never }

export type PracticeModuleItem = Feature & (PageRoute | PracticeLink) & {
  section: 'practice'
  showInPractice: true
  group: PracticeGroup
  path: string
  label: string
  icon: IconName
  iconTone: string
  badgeKey?: 'weak'
}

export type FeatureModule = (Feature & PageRoute & { showInPractice?: false }) | PracticeModuleItem

export const FEATURE_MODULES: readonly FeatureModule[] = [
  {
    id: 'home', section: 'home', routePath: '/', surface: 'glass-sharp', inSession: false,
    Page: lazy(() => import('../pages/HomePage').then(m => ({ default: m.HomePage }))),
  },
  {
    id: 'practice', section: 'practice', routePath: '/practice', surface: 'paper', inSession: false,
    Page: lazy(() => import('../pages/PracticePage').then(m => ({ default: m.PracticePage }))),
  },
  {
    id: 'library', section: 'library', routePath: '/library', surface: 'paper', inSession: false,
    Page: lazy(() => import('../pages/LibraryPage').then(m => ({ default: m.LibraryPage }))),
  },
  {
    id: 'me', section: 'me', routePath: '/me', surface: 'paper', inSession: false,
    Page: lazy(() => import('../pages/MePage').then(m => ({ default: m.MePage }))),
  },
  {
    id: 'learn', section: 'home', routePath: '/learn', surface: 'glass-soft', inSession: true,
    Page: lazy(() => import('../pages/LearnPage').then(m => ({ default: m.LearnPage }))),
  },
  {
    id: 'review', section: 'home', routePath: '/review', surface: 'glass-soft', inSession: true,
    Page: lazy(() => import('../pages/ReviewPage').then(m => ({ default: m.ReviewPage }))),
  },
  {
    id: 'practice-articles', section: 'practice', group: 'vocabulary', showInPractice: true,
    routePath: '/practice/articles', path: '/practice/articles', surface: 'glass-soft', inSession: true,
    label: 'de/het Sprint', icon: 'bolt', iconTone: 'text-[var(--accent-noun)]',
    Page: lazy(() => import('../pages/ArticleSprintPage').then(m => ({ default: m.ArticleSprintPage }))),
  },
  {
    id: 'practice-spelling', section: 'practice', group: 'vocabulary', showInPractice: true,
    routePath: '/practice/spelling', path: '/practice/spelling', surface: 'glass-soft', inSession: true,
    label: 'Spelling', icon: 'pen', iconTone: 'text-[var(--accent-teal-ink)]',
    Page: lazy(() => import('../pages/SpellingPage').then(m => ({ default: m.SpellingPage }))),
  },
  {
    id: 'practice-verbs', section: 'practice', group: 'vocabulary', showInPractice: true,
    routePath: '/practice/verbs', path: '/practice/verbs', surface: 'glass-soft', inSession: true,
    label: 'Verbs', icon: 'verb', iconTone: 'text-[var(--accent-amber)]',
    Page: lazy(() => import('../pages/VerbPracticePage').then(m => ({ default: m.VerbPracticePage }))),
  },
  {
    id: 'practice-cloze', section: 'practice', group: 'vocabulary', showInPractice: true,
    routePath: '/practice/cloze', path: '/practice/cloze', surface: 'glass-soft', inSession: true,
    label: 'Sentence Cloze', icon: 'quote', iconTone: 'text-[var(--accent-noun)]',
    Page: lazy(() => import('../pages/ClozePage').then(m => ({ default: m.ClozePage }))),
  },
  {
    id: 'practice-mistakes', section: 'practice',
    routePath: '/practice/mistakes', surface: 'glass-soft', inSession: true,
    Page: lazy(() => import('../pages/MistakesPage').then(m => ({ default: m.MistakesPage }))),
  },
  {
    id: 'practice-weak', section: 'practice', group: 'vocabulary', showInPractice: true,
    path: '/review?mode=weak', surface: 'glass-soft', inSession: true, badgeKey: 'weak',
    label: 'Weak words', icon: 'refresh', iconTone: 'text-[var(--accent-terracotta)]',
  },
  {
    id: 'practice-grammar-v2', section: 'practice', group: 'grammar', showInPractice: true,
    routePath: '/practice/grammar/v2', path: '/practice/grammar/v2', surface: 'glass-soft', inSession: true,
    label: 'Word order', icon: 'sliders', iconTone: 'text-[var(--accent-noun)]',
    Page: lazy(() => import('../pages/GrammarPracticePage').then(m => ({ default: m.WordOrderPracticePage }))),
  },
  {
    id: 'practice-grammar-separable', section: 'practice', group: 'grammar', showInPractice: true,
    routePath: '/practice/grammar/separable', path: '/practice/grammar/separable', surface: 'glass-soft', inSession: true,
    label: 'Separable verbs', icon: 'verb', iconTone: 'text-[var(--accent-teal-ink)]',
    Page: lazy(() => import('../pages/GrammarPracticePage').then(m => ({ default: m.SeparableVerbsPracticePage }))),
  },
  {
    id: 'practice-audio', section: 'practice', group: 'listening', showInPractice: true,
    routePath: '/practice/audio', path: '/practice/audio', surface: 'glass-soft', inSession: true,
    label: 'Audio Walk', icon: 'headphones', iconTone: 'text-[var(--accent-terracotta)]',
    Page: lazy(() => import('../pages/AudioWalkPage').then(m => ({ default: m.AudioWalkPage }))),
  },
]

export function getRouteFeature(pathname: string) {
  return FEATURE_MODULES.find(feature => feature.routePath && matchPath(feature.routePath, pathname))
}

export function isSessionPath(pathname: string): boolean {
  return getRouteFeature(pathname)?.inSession ?? false
}

export function isPaperPath(pathname: string): boolean {
  return getRouteFeature(pathname)?.surface === 'paper'
}

const groups: readonly [PracticeGroup, string][] = [
  ['vocabulary', 'Vocabulary'], ['grammar', 'Grammar'], ['listening', 'Listening'],
]

export function getPracticeGroups() {
  return groups.map(([id, label]) => ({
    id, label,
    items: FEATURE_MODULES.filter((item): item is PracticeModuleItem => item.showInPractice === true && item.group === id),
  })).filter(group => group.items.length > 0)
}
