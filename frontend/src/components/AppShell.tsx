import { useT, localizeLabel } from '../i18n/messages'
import { Suspense } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { getRouteFeature, PRIMARY_NAV } from '../features/registry'
import { Backdrop } from './Backdrop'
import { ErrorBoundary } from './ErrorBoundary'
import { Icon } from './Icons'
import { LanguageSelect } from './LanguageSelect'

export function AppShell() {
  const t = useT()
  const { pathname } = useLocation()
  const feature = getRouteFeature(pathname)
  const inSession = feature?.inSession
  const isPaper = feature?.surface === 'paper'
  return (
    <div className={'safe-frame isolate flex h-[100dvh] flex-col md:flex-row' + (isPaper ? ' bg-[var(--bg-paper)]' : '')}>
      {!isPaper && <Backdrop variant={feature?.surface === 'glass-sharp' ? 'sharp' : 'soft'} />}
      <main key={pathname} className={inSession
        ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
        : 'min-h-0 min-w-0 flex-1 overflow-y-auto'}>
        <div className={inSession
          ? 'mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col px-4 pt-3 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:p-5'
          : isPaper
            ? 'mx-auto flex min-h-full flex-col gap-4 px-5 py-4 md:max-w-3xl md:px-8 md:py-7'
            : 'mx-auto flex min-h-full max-w-2xl flex-col gap-3 p-4 md:p-5'}>
          {!inSession && (
            <div className="flex items-center justify-start md:hidden">
              <LanguageSelect surface={isPaper ? 'paper' : 'glass'} />
            </div>
          )}
          <ErrorBoundary resetKey={pathname} variant="inline">
            <Suspense fallback={<div className="min-h-16" aria-hidden="true" />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </div>
      </main>
      <nav aria-label={t('Primary navigation')} className={(inSession ? 'hidden md:flex' : 'flex') +
        ' shrink-0 justify-around border-t px-2 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:order-first md:w-48 md:flex-col md:justify-start md:gap-1 md:border-t-0 md:border-r md:px-4 md:py-7 ' +
        (isPaper
          ? 'border-[var(--border-subtle)] bg-[var(--surface-card)]/90 backdrop-blur-md'
          : 'border-[var(--border-glass)] bg-[var(--surface-glass)] backdrop-blur-lg')}>
        <div className="hidden md:flex items-center justify-between gap-2 px-3 pb-4">
          <span className="text-lg font-bold tracking-tight text-[var(--ink)]">Thoth</span>
          <LanguageSelect surface={isPaper ? 'paper' : 'glass'} />
        </div>
        {PRIMARY_NAV.map(({ section, path, label, icon, end }) => (
          <NavLink key={section} to={path} end={end} className={({ isActive }) =>
            'flex min-h-[44px] min-w-[44px] flex-1 flex-col items-center justify-center gap-1 transition-colors md:flex-none md:flex-row md:justify-start md:gap-3 md:rounded-sm md:px-3 ' +
            (isActive || feature?.section === section
              ? 'md:bg-[var(--surface-muted)] font-semibold text-[var(--ink)]'
              : 'font-medium text-[var(--ink-soft)] hover:text-[var(--ink)] focus-visible:text-[var(--ink)]')
          }>
            <Icon name={icon} size={22} />
            <span className="text-[11px] leading-tight md:text-sm">{localizeLabel(label)}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  )
}
