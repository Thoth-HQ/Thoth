import { t } from '../i18n.ts'
import type { Language, StudioMode } from '../types.ts'
import {
  ArrowUpRightIcon,
  BooksIcon,
  NewsIcon,
  SidebarIcon,
  ThothIbisIcon,
  WatchIcon,
} from './Icons.tsx'

interface NavigationRailProps {
  lang: Language
  mode: StudioMode
  isCompact: boolean
  railCollapsed: boolean
  onToggleRail: () => void
  onChangeMode: (mode: StudioMode) => void
  onChangeLang: (lang: Language) => void
}

export function TopBar({
  lang,
  mode,
  isCompact,
  railCollapsed,
  onToggleRail,
  onChangeMode,
  onChangeLang,
}: NavigationRailProps) {
  const showListToggle = mode !== 'books' && (isCompact || railCollapsed)

  return (
    <nav className="icon-rail" aria-label="Studio navigation">
      <div className="icon-rail-top">
        <div className="icon-rail-brand" title="Thoth Studio" aria-hidden="true">
          <ThothIbisIcon size={26} />
        </div>

        <button
          type="button"
          className={`rail-nav-btn${mode === 'news' ? ' active' : ''}`}
          aria-label={t(lang, 'news')}
          aria-current={mode === 'news' ? 'page' : undefined}
          title={t(lang, 'news')}
          onClick={() => onChangeMode('news')}
        >
          <NewsIcon />
        </button>

        <button
          type="button"
          className={`rail-nav-btn${mode === 'watch' ? ' active' : ''}`}
          aria-label={t(lang, 'watch')}
          aria-current={mode === 'watch' ? 'page' : undefined}
          title={t(lang, 'watch')}
          onClick={() => onChangeMode('watch')}
        >
          <WatchIcon />
        </button>

        <button
          type="button"
          className={`rail-nav-btn${mode === 'books' ? ' active' : ''}`}
          aria-label={t(lang, 'books')}
          aria-current={mode === 'books' ? 'page' : undefined}
          title={t(lang, 'books')}
          onClick={() => onChangeMode('books')}
        >
          <BooksIcon />
        </button>

        {showListToggle && (
          <button
            type="button"
            className="rail-nav-btn"
            aria-label={t(lang, 'toggleList')}
            aria-pressed={!railCollapsed}
            title={t(lang, 'toggleList')}
            onClick={onToggleRail}
          >
            <SidebarIcon />
          </button>
        )}
      </div>

      <div className="icon-rail-bottom">
        <button
          type="button"
          className="rail-lang-btn"
          aria-label="Language"
          title={lang === 'en' ? 'Switch to 中文' : 'Switch to EN'}
          onClick={() => onChangeLang(lang === 'en' ? 'zh' : 'en')}
        >
          {lang === 'en' ? 'EN' : '中'}
        </button>

        <a
          className="rail-back-link"
          href="/"
          aria-label={t(lang, 'app')}
          title={t(lang, 'app')}
        >
          <ArrowUpRightIcon />
        </a>
      </div>
    </nav>
  )
}

interface MobileTabBarProps {
  lang: Language
  mode: StudioMode
  onChangeMode: (mode: StudioMode) => void
}

export function MobileTabBar({ lang, mode, onChangeMode }: MobileTabBarProps) {
  return (
    <nav className="mobile-tab-bar" aria-label="Studio navigation">
      <button
        type="button"
        className={`mobile-tab-btn${mode === 'news' ? ' active' : ''}`}
        aria-current={mode === 'news' ? 'page' : undefined}
        onClick={() => onChangeMode('news')}
      >
        <NewsIcon size={18} />
        <span>{t(lang, 'news')}</span>
      </button>

      <button
        type="button"
        className={`mobile-tab-btn${mode === 'watch' ? ' active' : ''}`}
        aria-current={mode === 'watch' ? 'page' : undefined}
        onClick={() => onChangeMode('watch')}
      >
        <WatchIcon size={18} />
        <span>{t(lang, 'watch')}</span>
      </button>

      <button
        type="button"
        className={`mobile-tab-btn${mode === 'books' ? ' active' : ''}`}
        aria-current={mode === 'books' ? 'page' : undefined}
        onClick={() => onChangeMode('books')}
      >
        <BooksIcon size={18} />
        <span>{t(lang, 'books')}</span>
      </button>
    </nav>
  )
}
