import { useT, type Language } from '../i18n/messages'
import { savePreferences, usePreferences } from '../session/preferences'

type Props = {
  surface?: 'glass' | 'paper'
  onChange?: (language: Language) => void
}

export function LanguageSelect({ surface = 'glass', onChange }: Props) {
  const t = useT()
  const { language } = usePreferences()
  const style = surface === 'paper'
    ? 'border-[var(--border-subtle)] bg-[var(--surface-card)]/90'
    : 'frost border-black/10'

  return (
    <div className="relative inline-flex shrink-0 items-center">
      <select
        aria-label={t('Language')}
        value={language}
        onChange={event => {
          const next: Language = event.target.value === 'zh' ? 'zh' : 'en'
          void savePreferences({ language: next })
          onChange?.(next)
        }}
        className={
          'min-h-[36px] cursor-pointer appearance-none rounded-pill border pl-3 pr-7 text-xs font-semibold text-[var(--ink)] outline-none transition-colors hover:border-black/20 focus-visible:border-[var(--action-primary)] ' +
          style
        }
      >
        <option value="en">EN</option>
        <option value="zh">中文</option>
      </select>
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        className="pointer-events-none absolute right-2.5 size-3.5 text-[var(--ink-muted)]"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M4 6.5 8 10.5 12 6.5" />
      </svg>
    </div>
  )
}
