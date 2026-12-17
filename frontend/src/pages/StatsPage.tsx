import { useEffect, useState, type KeyboardEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { createDeck, deleteDeck, getStats, removeDeckFromShelf, updateDeckSettings } from '../api/client'
import { audioPlayer } from '../audio/player'
import { DeckLibrary } from '../components/DeckLibrary'
import { ExportSheet } from '../components/ExportSheet'
import { Icon } from '../components/Icons'
import { LoadState, useLoad } from '../components/LoadState'
import { invalidateStudyCache } from '../session/cache'
import { evictPrivateDeckPack } from '../session/packStore'
import { hydratePreferencesFromServer, savePreferences, usePreferences } from '../session/preferences'
import type { CreateDeckInput, DeckSettingsPatch, DeckSummary, ReviewBatchSize, StatsResult, User } from '../types/api'

const tabs = [['study', 'My Study'], ['preferences', 'Preferences']] as const
const batches: readonly [ReviewBatchSize, string][] = [[0, 'All'], [10, '10'], [20, '20'], [50, '50']]
const limits = [
  ['daily_new_limit', 'Daily new', 5, 100],
  ['daily_review_limit', 'Daily review', 10, 300],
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
      <span className="font-medium">{label}</span>
      <span className={'w-12 shrink-0 rounded-pill p-1 transition-colors ' +
        (checked ? 'bg-[var(--accent-teal)]' : 'bg-black/15')}>
        <span className={'block size-5 rounded-pill bg-white transition-transform ' +
          (checked ? 'translate-x-5' : '')} />
      </span>
    </button>
  )
}

type StudyProps = {
  stats: StatsResult
  user: User
  saving: boolean
  deckError: boolean
  onSaveDeck: (id: number, patch: DeckSettingsPatch) => Promise<boolean>
  onRemoveFromShelf: (id: number) => Promise<void>
  onCreateDeck: (input: CreateDeckInput) => Promise<boolean>
  onDeleteDeck: (id: number) => Promise<boolean>
  onEdit: () => void
  onLogout: () => void
}

function MyStudy({
  stats, user, saving, deckError, onSaveDeck, onRemoveFromShelf, onCreateDeck, onDeleteDeck, onEdit, onLogout,
}: StudyProps) {
  const [pickingDeck, setPickingDeck] = useState(false)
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
    ['Today', todayCount],
    ['Learned', stats.totals.learned],
    ['Mastered', stats.totals.mastered],
    ['Favorites', stats.totals.favorites ?? 0],
  ] as const
  const week = currentWeek(date)

  async function selectDeck(deck: DeckSummary) {
    if (await onSaveDeck(deck.id, { is_active: true })) setPickingDeck(false)
  }

  return (
    <>
      {active && (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Plan</h2>
            <button type="button" aria-expanded={pickingDeck}
              onClick={() => setPickingDeck(open => !open)}
              className="rounded-pill bg-[var(--surface-terracotta-soft)] px-4 text-sm font-semibold text-[var(--accent-terracotta)]">
              Change deck
            </button>
          </div>
          <div className="paper-card rounded-md p-4">
            <div className="flex items-center gap-4">
              <div aria-hidden="true"
                className="flex h-16 w-16 shrink-0 items-end overflow-hidden rounded-sm bg-[var(--accent-noun)] px-1.5 py-2 text-xs font-semibold leading-tight text-white">
                <span className="line-clamp-2 break-words">{active.name}</span>
              </div>
              <h3 className="min-w-0 text-lg font-semibold wrap-anywhere">{active.name}</h3>
            </div>
            <span aria-hidden="true" className="mt-4 block h-1.5 overflow-hidden rounded-pill bg-black/8">
              <span className="block h-full origin-left bg-[var(--accent-teal)]" style={{ transform: `scaleX(${ratio})` }} />
            </span>
            <div className="mt-2 flex items-center justify-between gap-2 text-sm text-[var(--ink-muted)] tabular-nums">
              <span>Learned {done}/{active.total_words}</span>
              <span>{done >= active.total_words ? 'Completed' : `${daysLeft} days left`}</span>
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3 text-sm">
              <span>Daily new <strong className="ml-1 font-semibold tabular-nums">{active.daily_new_limit}</strong></span>
              <button type="button" onClick={onEdit} className="px-2 font-semibold text-[var(--accent-terracotta)]">
                Edit
              </button>
            </div>
          </div>
          {deckError && <p role="alert" className="text-sm text-[var(--accent-danger)]">Could not update deck. Try again.</p>}
          {pickingDeck && (
            <DeckLibrary
              decks={stats.decks}
              saving={saving}
              onSelectDeck={selectDeck}
              onAddToShelf={async id => { await onSaveDeck(id, { is_active: false }) }}
              onRemoveFromShelf={onRemoveFromShelf}
              onCreateDeck={onCreateDeck}
              onDeleteDeck={onDeleteDeck}
            />
          )}
        </section>
      )}

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(9rem,100%),1fr))] gap-2">
        <Link to="/practice/articles" onClick={audioPlayer.unlock}
          className="paper-card flex min-h-12 items-center justify-between gap-2 rounded-md px-4 py-3 text-sm font-semibold text-[var(--ink)]">
          <span>de/het Sprint</span>
          <span className="text-[var(--accent-noun)]"><Icon name="bolt" size={18} /></span>
        </Link>
        <Link to="/practice/spelling" onClick={audioPlayer.unlock}
          className="paper-card flex min-h-12 items-center justify-between gap-2 rounded-md px-4 py-3 text-sm font-semibold text-[var(--ink)]">
          <span>Spelling</span>
          <span className="text-[var(--accent-teal-ink)]"><Icon name="pen" size={18} /></span>
        </Link>
        <Link to="/practice/verbs" onClick={audioPlayer.unlock}
          className="paper-card flex min-h-12 items-center justify-between gap-2 rounded-md px-4 py-3 text-sm font-semibold text-[var(--ink)]">
          <span>Verbs</span>
          <span className="text-[var(--accent-amber)]"><Icon name="verb" size={18} /></span>
        </Link>
        <Link to="/practice/audio" onClick={audioPlayer.unlock}
          className="paper-card flex min-h-12 items-center justify-between gap-2 rounded-md px-4 py-3 text-sm font-semibold text-[var(--ink)]">
          <span>Audio Walk</span>
          <span className="text-[var(--accent-terracotta)]"><Icon name="headphones" size={18} /></span>
        </Link>
        {(stats.totals.weak ?? 0) > 0 && (
          <Link to="/review?mode=weak" onClick={audioPlayer.unlock}
            className="paper-card flex min-h-12 items-center justify-between gap-2 rounded-md px-4 py-3 text-sm font-semibold text-[var(--ink)]">
            <span>Weak words</span>
            <span className="text-[var(--accent-terracotta)] tabular-nums">{stats.totals.weak}</span>
          </Link>
        )}
      </div>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Statistics</h2>
        <dl className="paper-card grid grid-cols-2 gap-x-6 gap-y-5 rounded-md p-5">
          {metrics.map(([label, count]) => (
            <div key={label}>
              <dt className="text-sm text-[var(--ink-muted)]">{label}</dt>
              <dd className="mt-1 flex items-baseline gap-1.5">
                <span className="text-2xl font-bold tabular-nums">{count}</span>
                <span className="text-sm text-[var(--ink-soft)]">words</span>
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="paper-card rounded-md p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Check-in</h2>
          <div className="flex items-center gap-3 text-sm font-medium text-[var(--ink-muted)] tabular-nums">
            {(stats.totals.today_study_seconds ?? 0) >= 60 && (
              <span>Today {Math.floor((stats.totals.today_study_seconds ?? 0) / 60)} min</span>
            )}
            <span>{stats.streak_days} day streak</span>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-7 gap-2 text-center">
          {week.map(({ label, iso, dayNum }) => {
            const record = history.get(iso)
            const studied = (record?.learned_count ?? 0) + (record?.reviewed_count ?? 0) > 0
            const isToday = iso === date
            return (
              <div key={iso} className="flex flex-col items-center gap-1.5">
                <span className={'text-xs font-medium ' +
                  (isToday ? 'text-[var(--accent-terracotta)]' : 'text-[var(--ink-soft)]')}>
                  {label}
                </span>
                <span className={'grid size-9 place-items-center rounded-pill text-sm font-semibold tabular-nums ' +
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
            const title = `${day}: ${learned} learned, ${reviewed} reviewed`
            const shade = count === 0 ? 'bg-black/8' : 'bg-[var(--accent-teal-ink)] ' +
              (count < 10 ? 'opacity-45' : count < 30 ? 'opacity-75' : 'opacity-100')
            return <li key={day} aria-label={title} title={title} className={'aspect-square rounded-sm ' + shade} />
          })}
        </ol>
      </section>

      <section className="paper-card flex items-center justify-between gap-3 rounded-md p-4">
        <div className="min-w-0 wrap-anywhere">
          {user.display_name && <h2 className="font-semibold">{user.display_name}</h2>}
          <p className="text-sm text-[var(--ink-muted)]">{user.email}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={() => setExportOpen(true)}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-pill bg-[var(--surface-muted)] px-3.5 text-sm font-semibold text-[var(--ink)]">
            <Icon name="download" size={16} />
            <span>Export</span>
          </button>
          <button type="button" className="shrink-0 px-2 font-medium underline" onClick={onLogout}>Sign out</button>
        </div>
      </section>
      {exportOpen && <ExportSheet defaultScope="all" onClose={() => setExportOpen(false)} />}
    </>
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
  const prefs = usePreferences()
  const active = decks?.find(deck => deck.is_active) ?? decks?.[0]

  return (
    <>
      {deckError && <p role="alert" className="text-sm text-[var(--accent-danger)]">Could not save settings. Try again.</p>}
      {active ? (
        <section className="paper-card divide-y divide-[var(--border-subtle)] rounded-md px-4">
          {limits.map(([key, label, step, max]) => (
            <div className="flex items-center justify-between gap-2 py-2.5" key={key}>
              <span className="font-medium">{label}</span>
              <div className="flex items-center tabular-nums">
                <button type="button" aria-label={'Decrease ' + label} className="text-xl disabled:opacity-40"
                  disabled={saving || active[key] <= step}
                  onClick={() => void onSaveDeck(active.id, { [key]: Math.max(step, active[key] - step) })}>−</button>
                <output aria-label={label} className="w-12 text-center font-semibold">{active[key]}</output>
                <button type="button" aria-label={'Increase ' + label} className="text-xl disabled:opacity-40"
                  disabled={saving || active[key] >= max}
                  onClick={() => void onSaveDeck(active.id, { [key]: Math.min(max, active[key] + step) })}>+</button>
              </div>
            </div>
          ))}
          <SwitchRow label="Hide de/het" checked={active.hide_article_before_answer} disabled={saving}
            onToggle={() => void onSaveDeck(active.id, { hide_article_before_answer: !active.hide_article_before_answer })} />
        </section>
      ) : (
        <LoadState failed={failed} retry={retry} />
      )}
      <section className="paper-card divide-y divide-[var(--border-subtle)] rounded-md px-4">
        <button type="button" aria-label="Auto-play"
          className="flex w-full items-center justify-between gap-3 py-3.5 text-left"
          onClick={() => void savePreferences({ autoPlay: prefs.autoPlay === 'all' ? 'off' : 'all' })}>
          <span className="font-medium">Auto-play</span>
          <span className="text-sm font-medium text-[var(--ink-muted)]">{prefs.autoPlay === 'all' ? 'All' : 'Off'}</span>
        </button>
        <SwitchRow label="Article colors" checked={prefs.articleColors}
          onToggle={() => void savePreferences({ articleColors: !prefs.articleColors })} />
        <SwitchRow label="Syllable breaks" checked={prefs.syllableBreaks}
          onToggle={() => void savePreferences({ syllableBreaks: !prefs.syllableBreaks })} />
        <div className="flex items-center justify-between gap-3 py-2.5">
          <span className="font-medium">Review batch</span>
          <div role="group" aria-label="Review batch" className="flex items-center gap-1 rounded-pill bg-[var(--surface-muted)] p-1">
            {batches.map(([value, label]) => (
              <button key={value} type="button" aria-pressed={prefs.reviewBatchSize === value}
                onClick={() => void savePreferences({ reviewBatchSize: value })}
                className={'min-h-[36px] min-w-[36px] rounded-pill px-2.5 text-xs font-medium transition-colors tabular-nums ' +
                  (prefs.reviewBatchSize === value
                    ? 'bg-[var(--surface-card)] font-semibold text-[var(--ink)] shadow-xs'
                    : 'text-[var(--ink-muted)]')}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </section>
    </>
  )
}

export function StatsPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [params, setParams] = useSearchParams()
  const tab = tabs.find(([key]) => key === params.get('tab'))?.[0] ?? 'study'
  const { data, setData, failed, retry } = useLoad(getStats)
  const [saving, setSaving] = useState(false)
  const [deckError, setDeckError] = useState(false)

  useEffect(() => {
    if (data?.preferences) hydratePreferencesFromServer(user.id, data.preferences)
  }, [data?.preferences, user.id])

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }
    if (!Object.hasOwn(next, event.key)) return
    event.preventDefault()
    const offset = next[event.key as keyof typeof next]
    const key = tabs[(offset + tabs.length) % tabs.length][0]
    document.getElementById(key)?.focus()
    setParams({ tab: key })
  }

  async function saveDeck(id: number, patch: DeckSettingsPatch) {
    if (saving || !data) return false
    setSaving(true)
    setDeckError(false)
    const previous = data
    const updatedDecks = data.decks.map(deck => deck.id === id
      ? { ...deck, ...patch, ...(patch.is_active !== undefined ? { in_shelf: true } : {}) }
      : patch.is_active ? { ...deck, is_active: false } : deck)
    setData({ ...data, decks: updatedDecks })
    try {
      const confirmed = await updateDeckSettings(id, patch)
      invalidateStudyCache()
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

  async function handleRemoveFromShelf(id: number) {
    if (saving || !data) return
    setSaving(true)
    setDeckError(false)
    const previous = data
    setData({
      ...data,
      decks: data.decks.map(deck => deck.id === id ? { ...deck, in_shelf: false } : deck),
    })
    try {
      await removeDeckFromShelf(id)
      invalidateStudyCache()
    } catch {
      setData(previous)
      setDeckError(true)
    } finally {
      setSaving(false)
    }
  }

  async function handleCreateDeck(input: CreateDeckInput) {
    if (saving || !data) return false
    setSaving(true)
    setDeckError(false)
    try {
      const created = await createDeck(input)
      invalidateStudyCache()
      setData(current => current ? { ...current, decks: [...current.decks, created] } : current)
      return true
    } catch {
      setDeckError(true)
      return false
    } finally {
      setSaving(false)
    }
  }

  async function handleDeleteDeck(id: number) {
    if (saving || !data) return false
    setSaving(true)
    setDeckError(false)
    try {
      await deleteDeck(id)
      await evictPrivateDeckPack(user.id, id)
      invalidateStudyCache()
      setData(await getStats())
      return true
    } catch {
      setDeckError(true)
      return false
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="flex justify-center pt-1">
        <div role="tablist" aria-label="Study sections" className="grid w-full max-w-xs grid-cols-2 rounded-pill bg-[var(--surface-muted)] p-1">
          {tabs.map(([key, label], index) => (
            <button key={key} id={key} role="tab" aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
              aria-controls="study-panel" onKeyDown={event => move(event, index)} onClick={() => setParams({ tab: key })}
              className="rounded-pill px-4 text-sm text-[var(--ink-muted)] transition-colors aria-selected:bg-[var(--surface-card)] aria-selected:font-semibold aria-selected:text-[var(--ink)] aria-selected:shadow-xs">
              {label}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" id="study-panel" aria-labelledby={tab} className="flex flex-col gap-4">
        {tab === 'study'
          ? (data ? <MyStudy stats={data} user={user} saving={saving} deckError={deckError}
              onSaveDeck={saveDeck} onRemoveFromShelf={handleRemoveFromShelf}
              onCreateDeck={handleCreateDeck} onDeleteDeck={handleDeleteDeck}
              onEdit={() => setParams({ tab: 'preferences' })} onLogout={onLogout} />
            : <LoadState failed={failed} retry={retry} />)
          : <Preferences decks={data?.decks} failed={failed} retry={retry} saving={saving}
              deckError={deckError} onSaveDeck={saveDeck} />}
      </div>
    </>
  )
}
