import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { Backdrop } from './Backdrop'
import { Icon } from './Icons'

const destinations = [['/', '学习', 'book'], ['/decks', '词书', 'decks'], ['/stats', '统计', 'stats']] as const

export function AppShell() {
  const { pathname } = useLocation()
  const inSession = pathname === '/learn' || pathname === '/review'
  return (
    <div lang="zh-CN" className="safe-frame isolate flex h-[100dvh] flex-col md:flex-row">
      <Backdrop variant={pathname === '/' ? 'sharp' : 'soft'} />
      <main key={pathname} className={inSession
        ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
        : 'min-h-0 min-w-0 flex-1 overflow-y-auto'}>
        <div className={inSession
          ? 'mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col px-4 pt-3 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:p-5'
          : 'mx-auto flex min-h-full max-w-2xl flex-col gap-3 p-4 md:p-5'}>
          <Outlet />
        </div>
      </main>
      <nav aria-label="主导航" className={(inSession ? 'hidden md:flex' : 'flex') +
        ' shrink-0 justify-around border-t border-[var(--border-glass)] bg-[var(--surface-glass)] pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] backdrop-blur-lg md:border-t-0 md:border-r md:order-first md:w-44 md:flex-col md:justify-start md:gap-3 md:p-5 md:pb-5'}>
        {destinations.map(([path, label, icon]) => (
          <NavLink key={path} to={path} end className={({ isActive }) =>
            'flex min-h-[44px] min-w-[44px] flex-1 flex-col items-center justify-center gap-1 py-1 text-sm transition-colors md:flex-none md:flex-row md:gap-3 md:text-base ' +
            (isActive ? 'font-bold text-[var(--ink)]' : 'text-[var(--ink-muted)] hover:text-[var(--ink)] focus-visible:text-[var(--ink)]')
          }>
            <Icon name={icon} />{label}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}
