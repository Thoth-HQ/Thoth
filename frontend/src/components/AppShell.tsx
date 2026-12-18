import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { Backdrop } from './Backdrop'
import { ErrorBoundary } from './ErrorBoundary'
import { Icon } from './Icons'

const destinations = [['/', 'Learn', 'book'], ['/decks', 'Content', 'decks'], ['/stats', 'My Study', 'stats']] as const

export function AppShell() {
  const { pathname } = useLocation()
  const inSession = pathname === '/learn' || pathname === '/review' || pathname === '/practice/articles' ||
    pathname === '/practice/spelling' || pathname === '/practice/verbs' || pathname === '/practice/audio'
  const isPaper = pathname === '/decks' || pathname === '/stats'
  return (
    <div lang="en" className={'safe-frame isolate flex h-[100dvh] flex-col md:flex-row' + (isPaper ? ' bg-[var(--bg-paper)]' : '')}>
      {!isPaper && <Backdrop variant={pathname === '/' ? 'sharp' : 'soft'} />}
      <main key={pathname} className={inSession
        ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
        : 'min-h-0 min-w-0 flex-1 overflow-y-auto'}>
        <div className={inSession
          ? 'mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col px-4 pt-3 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:p-5'
          : 'mx-auto flex min-h-full max-w-2xl flex-col gap-3 p-4 md:p-5'}>
          <ErrorBoundary resetKey={pathname} variant="inline">
            <Outlet />
          </ErrorBoundary>
        </div>
      </main>
      <nav aria-label="Primary navigation" className={(inSession ? 'hidden md:flex' : 'flex') +
        (isPaper
          ? ' shrink-0 justify-around border-t border-[var(--border-subtle)] bg-[var(--surface-card)]/90 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] backdrop-blur-md md:border-t-0 md:border-r md:order-first md:w-44 md:flex-col md:justify-start md:gap-2 md:p-5 md:pb-5'
          : ' shrink-0 justify-around border-t border-[var(--border-glass)] bg-[var(--surface-glass)] pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] backdrop-blur-lg md:border-t-0 md:border-r md:order-first md:w-44 md:flex-col md:justify-start md:gap-2 md:p-5 md:pb-5')}>
        {destinations.map(([path, label, icon]) => (
          <NavLink key={path} to={path} end className={({ isActive }) =>
            'flex min-h-[44px] min-w-[44px] flex-1 flex-col items-center justify-center gap-1 py-1 text-sm transition-colors md:flex-none md:flex-row md:justify-start md:gap-3 md:rounded-sm md:px-3 md:text-base ' +
            (isActive ? 'font-semibold text-[var(--ink)]' : 'text-[var(--ink-soft)] hover:text-[var(--ink)] focus-visible:text-[var(--ink)]')
          }>
            <Icon name={icon} size={22} />
            <span className="sr-only md:not-sr-only">{label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  )
}
