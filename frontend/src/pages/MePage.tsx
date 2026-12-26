import { useT, localizeLabel } from '../i18n/messages'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { getStats, updateDeckSettings } from '../api/client'
import { ExportSheet } from '../components/ExportSheet'
import { Icon } from '../components/Icons'
import { LoadState, useLoad } from '../components/LoadState'
import { PaperRow } from '../components/PaperRow'
import { invalidateLearnSession, invalidateStudyCache } from '../session/cache'
import { hydratePreferencesFromServer, savePreferences, usePreferences } from '../session/preferences'
import type { DeckSettingsPatch, DeckSummary, ReviewBatchSize, StatsResult, User } from '../types/api'

const batches: readonly [ReviewBatchSize, string][] = [[0, 'All'], [10, '10'], [20, '20'], [50, '50']]
const limits = [
  ['daily_new_limit', 'Daily new', 5, 100],
] as const
const weekLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

function currentWeek(todayIso: string) {
  const anchor = Date.parse(todayIso + 'T00:00:00Z')
  const dayOfWeek = new Date(anchor).getUTCDay()
  const monday = anchor - ((dayOfWeek + 6) % 7) * 86400000
  return weekLabels.map((label, idx) => {
    const iso = new Date(monday + idx * 86400000).toISOString().slice(0, 10)
    return { label, iso, dayNum: Number(iso.slice(8, 10)) }
  })
}

function SwitchRow({ label, checked, disabled, onToggle }: {
  label: string; checked: boolean; disabled?: boolean; onToggle: () => void
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} disabled={disabled}
      className="flex w-full items-center justify-between gap-3 py-3.5 text-left disabled:opacity-50"
      onClick={onToggle}>
      <span className="font-medium">{localizeLabel(label)}</span>
      <span className={'w-12 shrink-0 rounded-pill p-1 transition-colors ' +
        (checked ? 'bg-[var(--accent-teal)]' : 'bg-black/15')}>
        <span className={'block size-5 rounded-pill bg-white transition-transform ' +
          (checked ? 'translate-x-5' : '')} />
      </span>
    </button>
  )
}

function Overview({ stats, user, onEdit, onLogout }: {
  stats: StatsResult
  user: User
  onEdit: () => void
  onLogout: () => void
}) {
  const t = useT()
  const [exportOpen, setExportOpen] = useState(false)
  const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' })
  const history = new Map(stats.checkins.map(entry => [entry.date, entry]))
  const today = history.get(date)
  const todayCount = (today?.learned_count ?? 0) + (today?.reviewed_count ?? 0)
  const active = stats.decks.find(deck => deck.is_active) ?? stats.decks[0]
  const done = active ? active.learned_words + active.mastered_words : 0
  const ratio = active?.total_words ? done / active.total_words : 0
  const remaining = active ? Math.max(0, active.total_words - done) : 0
  const daysLeft = active ? Math.ceil(remaining / Math.max(1, active.daily_new_limit)) : 0
  const metrics = [
    [t('Today'), todayCount],
    [t('Learned'), stats.totals.learned],
    [t('Mastered'), stats.totals.mastered],
    [t('Favorites'), stats.totals.favorites ?? 0],
  ] as const
  const week = currentWeek(date)

  return (
    <div className="grid gap-4 md:grid-cols-2 md:items-start">
      <div className="grid min-w-0 gap-4">
        {active && (
          <section className="paper-card rounded-md px-4 pt-4">
            <h2 className="sr-only">{t('Plan')}</h2>
            <div className="flex items-center gap-3.5">
              <div aria-hidden="true"
                className="flex h-16 w-[54px] shrink-0 items-end overflow-hidden rounded-sm bg-[var(--accent-noun)] p-1.5 text-[10px] font-bold leading-tight text-white">
                <span className="line-clamp-2 wrap-anywhere">{active.name}</span>
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-[17px] font-semibold wrap-anywhere">{active.name}</h3>
                <span aria-hidden="true" className="mt-2 block h-1.5 overflow-hidden rounded-pill bg-black/8">
                  <span className="block h-full origin-left bg-[var(--accent-teal)]" style={{ transform: `scaleX(${ratio})` }} />
                </span>
                <div className="mt-1.5 flex flex-wrap justify-between gap-x-2 text-[13px] text-[var(--ink-soft)] tabular-nums">
                  <span>{t('Learned')} {done}/{active.total_words}</span>
                  <span>{remaining === 0 ? t('Completed') : t(daysLeft === 1 ? '{0} day left' : '{0} days left', daysLeft)}</span>
                </div>
              </div>
            </div>
            <Link to="/library?view=decks" className="inline-flex items-center text-sm font-semibold text-[var(--accent-terracotta)]">
              {t('Change deck')}
            </Link>
            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] py-1 text-[15px]">
              <span>{t('Daily new')} <strong className="ml-1 font-semibold tabular-nums">{active.daily_new_limit}</strong></span>
              <button type="button" onClick={onEdit} className="text-right font-semibold text-[var(--accent-terracotta)]">{t('Edit')}</button>
            </div>
          </section>
        )}
        <section className="flex flex-col gap-2">
          <h2 className="sr-only">{t('Statistics')}</h2>
          <dl className="paper-card grid grid-cols-2 gap-x-6 gap-y-5 rounded-md p-5">
            {metrics.map(([label, count]) => (
              <div key={label}>
                <dt className="text-sm text-[var(--ink-muted)]">{localizeLabel(label)}</dt>
                <dd className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-2xl font-bold tabular-nums">{count}</span>
                  <span className="text-sm text-[var(--ink-soft)]">{t('words')}</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
      <div className="grid min-w-0 gap-4">
        <section className="paper-card rounded-md p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{t('Check-in')}</h2>
            <div className="flex items-center gap-3 text-sm font-medium text-[var(--ink-muted)] tabular-nums">
              {(stats.totals.today_study_seconds ?? 0) >= 60 && (
                <span>{t('Today')} {Math.floor((stats.totals.today_study_seconds ?? 0) / 60)} {t('min')}</span>
              )}
              <span>{t('{0} day streak', stats.streak_days)}</span>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-7 gap-1 text-center">
            {week.map(({ label, iso, dayNum }) => {
              const record = history.get(iso)
              const studied = (record?.learned_count ?? 0) + (record?.reviewed_count ?? 0) > 0
              const isToday = iso === date
              return (
                <div key={iso} className="flex flex-col items-center gap-1.5">
                  <span className={'text-xs font-medium ' +
                    (isToday ? 'text-[var(--accent-terracotta)]' : 'text-[var(--ink-soft)]')}>
                    {localizeLabel(label)}
                  </span>
                  <span className={'grid aspect-square w-full max-w-9 place-items-center rounded-pill text-sm font-semibold tabular-nums ' +
                    (isToday ? 'bg-[var(--action-primary)] text-white'
                      : studied ? 'bg-[var(--surface-teal-soft)] text-[var(--accent-teal-ink)]'
                      : 'bg-[var(--surface-muted)] text-[var(--ink-muted)]')}>
                    {dayNum}
                  </span>
                </div>
              )
            })}
          </div>
          <ol className="mt-4 grid grid-cols-10 gap-1.5 border-t border-[var(--border-subtle)] pt-4 md:grid-cols-15">
            {Array.from({ length: 30 }, (_, index) => {
              const day = new Date(Date.parse(date) - (29 - index) * 86400000).toISOString().slice(0, 10)
              const record = history.get(day)
              const learned = record?.learned_count ?? 0
              const reviewed = record?.reviewed_count ?? 0
              const count = learned + reviewed
              const title = t('{0}: {1} learned, {2} reviewed', day, learned, reviewed)
              const shade = count === 0 ? 'bg-black/8' : 'bg-[var(--accent-teal-ink)] ' +
                (count < 10 ? 'opacity-45' : count < 30 ? 'opacity-75' : 'opacity-100')
              return <li key={day} aria-label={title} title={title} className={'aspect-square rounded-sm ' + shade} />
            })}
          </ol>
        </section>
        <section className="paper-card divide-y divide-[var(--border-subtle)] rounded-md">
          <button type="button" onClick={onEdit} className="block w-full">
            <PaperRow icon="sliders" label={t('Preferences')} />
          </button>
          <button type="button" onClick={() => setExportOpen(true)} className="block w-full">
            <PaperRow icon="download" label={t('Export')} />
          </button>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0 wrap-anywhere">
              {user.display_name && <h2 className="font-semibold">{user.display_name}</h2>}
              <p className="text-sm text-[var(--ink-muted)]">{user.email}</p>
            </div>
            <button type="button" className="shrink-0 text-sm font-medium underline" onClick={onLogout}>{t('Sign out')}</button>
          </div>
        </section>
      </div>
      {exportOpen && <ExportSheet defaultScope="all" onClose={() => setExportOpen(false)} />}
    </div>
  )
}

function Preferences({ decks, failed, retry, saving, deckError, onSaveDeck }: {
  decks?: DeckSummary[]
  failed: boolean
  retry: () => void
  saving: boolean
  deckError: boolean
  onSaveDeck: (id: number, patch: DeckSettingsPatch) => Promise<boolean>
}) {
  const t = useT()
  const prefs = usePreferences()
  const active = decks?.find(deck => deck.is_active) ?? decks?.[0]

  return (
    <>
      {deckError && <p role="alert" className="text-sm text-[var(--accent-danger)]">{t('Could not save settings. Try again.')}</p>}
      {active ? (
        <section className="paper-card divide-y divide-[var(--border-subtle)] rounded-md px-4">
          {limits.map(([key, label, step, max]) => (
            <div className="flex items-center justify-between gap-2 py-2.5" key={key}>
              <span className="font-medium">{localizeLabel(label)}</span>
              <div className="flex items-center tabular-nums">
                <button type="button" aria-label={t('Decrease') + ' ' + localizeLabel(label)} className="text-xl disabled:opacity-40"
                  disabled={saving || active[key] <= step}
                  onClick={() => void onSaveDeck(active.id, { [key]: Math.max(step, active[key] - step) })}>−</button>
                <output aria-label={localizeLabel(label)} className="w-12 text-center font-semibold">{active[key]}</output>
                <button type="button" aria-label={t('Increase') + ' ' + localizeLabel(label)} className="text-xl disabled:opacity-40"
                  disabled={saving || active[key] >= max}
                  onClick={() => void onSaveDeck(active.id, { [key]: Math.min(max, active[key] + step) })}>+</button>
              </div>
            </div>
          ))}
          <SwitchRow label={t('Hide de/het')} checked={active.hide_article_before_answer} disabled={saving}
            onToggle={() => void onSaveDeck(active.id, { hide_article_before_answer: !active.hide_article_before_answer })} />
        </section>
      ) : (
        <LoadState failed={failed} retry={retry} />
      )}
      <section className="paper-card divide-y divide-[var(--border-subtle)] rounded-md px-4">
        <button type="button" aria-label={t('Auto-play')}
          className="flex w-full items-center justify-between gap-3 py-3.5 text-left"
          onClick={() => void savePreferences({ autoPlay: prefs.autoPlay === 'all' ? 'off' : 'all' })}>
          <span className="font-medium">{t('Auto-play')}</span>
          <span className="text-sm font-medium text-[var(--ink-muted)]">{prefs.autoPlay === 'all' ? t('All') : t('Off')}</span>
        </button>
        <SwitchRow label={t('Article colors')} checked={prefs.articleColors}
          onToggle={() => void savePreferences({ articleColors: !prefs.articleColors })} />
        <SwitchRow label={t('Syllable breaks')} checked={prefs.syllableBreaks}
          onToggle={() => void savePreferences({ syllableBreaks: !prefs.syllableBreaks })} />
        <div className="flex items-center justify-between gap-3 py-2.5">
          <span className="font-medium">{t('Language')}</span>
          <div role="group" aria-label={t('Language')} className="flex items-center gap-1 rounded-pill bg-[var(--surface-muted)] p-1">
            {([['en', 'English'], ['zh', '中文']] as const).map(([value, name]) => (
              <button key={value} type="button" aria-pressed={prefs.language === value}
                onClick={() => void savePreferences({ language: value })}
                className={'min-h-[36px] min-w-[36px] rounded-pill px-2.5 text-xs font-medium transition-colors tabular-nums ' +
                  (prefs.language === value
                    ? 'bg-[var(--surface-card)] font-semibold text-[var(--ink)] shadow-xs'
                    : 'text-[var(--ink-muted)]')}>
                {name}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between gap-3 py-2.5">
          <span className="font-medium">{t('Review batch')}</span>
          <div role="group" aria-label={t('Review batch')} className="flex items-center gap-1 rounded-pill bg-[var(--surface-muted)] p-1">
            {batches.map(([value, label]) => (
              <button key={value} type="button" aria-pressed={prefs.reviewBatchSize === value}
                onClick={() => void savePreferences({ reviewBatchSize: value })}
                className={'min-h-[36px] min-w-[36px] rounded-pill px-2.5 text-xs font-medium transition-colors tabular-nums ' +
                  (prefs.reviewBatchSize === value
                    ? 'bg-[var(--surface-card)] font-semibold text-[var(--ink)] shadow-xs'
                    : 'text-[var(--ink-muted)]')}>
                {localizeLabel(label)}
              </button>
            ))}
          </div>
        </div>
      </section>
    </>
  )
}

export function MePage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const t = useT()
  const [params, setParams] = useSearchParams()
  const { data, setData, failed, retry } = useLoad(getStats)
  const [saving, setSaving] = useState(false)
  const [deckError, setDeckError] = useState(false)

  useEffect(() => {
    if (data?.preferences) hydratePreferencesFromServer(user.id, data.preferences)
  }, [data?.preferences, user.id])

  async function saveDeck(id: number, patch: DeckSettingsPatch) {
    if (saving || !data) return false
    setSaving(true)
    setDeckError(false)
    const previous = data
    const updatedDecks = data.decks.map(deck => deck.id === id ? { ...deck, ...patch } : deck)
    setData({ ...data, decks: updatedDecks })
    try {
      const confirmed = await updateDeckSettings(id, patch)
      if (confirmed.is_active !== previous.decks.find(deck => deck.id === id)?.is_active) invalidateLearnSession()
      else invalidateStudyCache()
      setData({
        ...previous,
        decks: updatedDecks.map(deck => deck.id === id ? confirmed : deck),
      })
      return true
    } catch {
      setData(previous)
      setDeckError(true)
      return false
    } finally {
      setSaving(false)
    }
  }

  if (params.get('tab') === 'preferences') {
    return (
      <>
        <header>
          <Link to="/me" aria-label={t('Back to Me')} className="inline-flex min-h-[44px] items-center gap-1 font-medium">
            <Icon name="back" size={18} /> {t('Me')}
          </Link>
          <h1 className="text-3xl font-bold tracking-tight">{t('Preferences')}</h1>
        </header>
        <Preferences decks={data?.decks} failed={failed} retry={retry} saving={saving}
          deckError={deckError} onSaveDeck={saveDeck} />
      </>
    )
  }

  return (
    <>
      <h1 className="text-3xl font-bold tracking-tight">{t('Me')}</h1>
      {data
        ? <Overview stats={data} user={user}
            onEdit={() => setParams({ tab: 'preferences' })} onLogout={onLogout} />
        : <LoadState failed={failed} retry={retry} />}
    </>
  )
}
