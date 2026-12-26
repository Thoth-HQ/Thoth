import { useT, localizeLabel } from '../i18n/messages'
import { useIsDemo } from '../session/demoMode'
import { useId, useState, type FormEvent, type KeyboardEvent } from 'react'
import type { CreateDeckInput, DeckLevel, DeckSummary } from '../types/api'
import { DeckProgress } from './DeckProgress'
import { Icon } from './Icons'

const libraryTabs = [
  ['shelf', 'My Shelf'],
  ['catalog', 'Catalog'],
] as const

const levelLabels: Record<DeckLevel, string> = {
  'a0': 'A0',
  'a1': 'A1',
  'a2': 'A2',
  'b1': 'B1',
  'b2': 'B2',
  'c1': 'C1',
  'c2': 'C2',
  'a0-a1': 'A0–A1',
  'b1-b2': 'B1–B2',
  'c1-c2': 'C1–C2',
  'mixed': 'Mixed',
}

const createLevels: DeckLevel[] = ['mixed', 'a1', 'a2', 'b1', 'b2', 'c1', 'c2']
const levelOrder: DeckLevel[] = ['a0', 'a1', 'a2', 'a0-a1', 'b1', 'b2', 'b1-b2', 'c1', 'c2', 'c1-c2', 'mixed']

type Props = {
  decks: DeckSummary[]
  saving: boolean
  onSelectDeck: (deck: DeckSummary) => Promise<void>
  onAddToShelf: (id: number) => Promise<void>
  onRemoveFromShelf: (id: number) => Promise<void>
  onCreateDeck: (input: CreateDeckInput) => Promise<boolean>
  onDeleteDeck: (id: number) => Promise<boolean>
}

export function DeckLibrary({
  decks, saving, onSelectDeck, onAddToShelf, onRemoveFromShelf, onCreateDeck, onDeleteDeck,
}: Props) {
  const t = useT()
  const isDemo = useIsDemo()
  const [tab, setTab] = useState<'shelf' | 'catalog'>('shelf')
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [level, setLevel] = useState<DeckLevel>('mixed')
  const [levelFilter, setLevelFilter] = useState<'all' | DeckLevel>('all')
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null)
  const formId = useId()

  const shelfDecks = decks.filter(deck => (deck.in_shelf ?? true) || deck.is_active || deck.is_public === false)
  const publicDecks = decks.filter(deck => deck.is_public !== false)
  const distinctLevels = levelOrder.filter(item => publicDecks.some(deck => deck.level === item))
  const visibleCatalogDecks = levelFilter === 'all'
    ? publicDecks
    : publicDecks.filter(deck => deck.level === levelFilter)

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: libraryTabs.length - 1 }
    if (!Object.hasOwn(next, event.key)) return
    event.preventDefault()
    const target = libraryTabs[(next[event.key as keyof typeof next] + libraryTabs.length) % libraryTabs.length][0]
    setTab(target)
    document.getElementById('deck-tab-' + target)?.focus()
  }

  async function submitCreate(event: FormEvent) {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed || saving) return
    if (await onCreateDeck({ name: trimmed, level })) {
      setName('')
      setLevel('mixed')
      setCreating(false)
      setTab('shelf')
    }
  }

  async function confirmDelete(id: number) {
    if (await onDeleteDeck(id)) setConfirmDeleteId(null)
  }

  const displayedDecks = tab === 'shelf' ? shelfDecks : visibleCatalogDecks

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label={t('Deck library')}
          className="grid grid-cols-2 rounded-pill bg-[var(--surface-muted)] p-1">
          {libraryTabs.map(([key, label], index) => (
            <button key={key} id={'deck-tab-' + key} type="button" role="tab"
              aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
              aria-controls="deck-library-panel"
              onKeyDown={event => moveTab(event, index)}
              onClick={() => {
                setTab(key)
                setConfirmDeleteId(null)
              }}
              className="rounded-pill px-4 text-sm text-[var(--ink-muted)] transition-colors aria-selected:bg-[var(--surface-card)] aria-selected:font-semibold aria-selected:text-[var(--ink)] aria-selected:shadow-xs">
              {localizeLabel(label)}
            </button>
          ))}
        </div>
        {!isDemo && <button type="button" aria-expanded={creating} disabled={saving}
          onClick={() => setCreating(open => !open)}
          className="inline-flex items-center gap-1.5 rounded-pill px-3 text-sm font-semibold text-[var(--accent-terracotta)] disabled:opacity-50">
          <Icon name="plus" size={16} />
          {t('New deck')}
        </button>}
      </div>

      {!isDemo && creating && (
        <form onSubmit={event => void submitCreate(event)} className="paper-card flex flex-col gap-3 rounded-md p-4">
          <div>
            <label htmlFor={formId} className="sr-only">{t('Deck name')}</label>
            <input id={formId} type="text" value={name} onChange={event => setName(event.target.value)}
              maxLength={80} required placeholder={t('Deck name')}
              className="min-h-11 w-full rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-3 text-[var(--ink)] outline-none focus:border-[var(--action-primary)]" />
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('Deck level')}>
            {createLevels.map(item => (
              <button key={item} type="button" aria-pressed={level === item}
                onClick={() => setLevel(item)}
                className={'rounded-pill px-3 text-sm font-medium transition-colors ' +
                  (level === item
                    ? 'bg-[var(--action-primary)] text-white'
                    : 'bg-[var(--surface-muted)] text-[var(--ink-muted)]')}>
                {localizeLabel(levelLabels[item])}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-end gap-2">
            <button type="button" disabled={saving}
              onClick={() => {
                setCreating(false)
                setName('')
              }}
              className="rounded-pill px-3 text-sm font-medium text-[var(--ink-muted)] disabled:opacity-50">
              {t('Cancel')}
            </button>
            <button type="submit" disabled={saving || !name.trim()}
              className="rounded-pill bg-[var(--action-primary)] px-4 text-sm font-semibold text-white disabled:opacity-50">
              {t('Create')}
            </button>
          </div>
        </form>
      )}

      {tab === 'catalog' && distinctLevels.length > 1 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('Filter catalog by level')}>
          <button type="button" aria-pressed={levelFilter === 'all'}
            onClick={() => setLevelFilter('all')}
            className={'rounded-pill px-3 text-sm font-medium transition-colors ' +
              (levelFilter === 'all'
                ? 'bg-[var(--action-primary)] text-white'
                : 'bg-[var(--surface-muted)] text-[var(--ink-muted)]')}>
            {t('All')}
          </button>
          {distinctLevels.map(item => (
            <button key={item} type="button" aria-pressed={levelFilter === item}
              onClick={() => setLevelFilter(item)}
              className={'rounded-pill px-3 text-sm font-medium transition-colors ' +
                (levelFilter === item
                  ? 'bg-[var(--action-primary)] text-white'
                  : 'bg-[var(--surface-muted)] text-[var(--ink-muted)]')}>
              {localizeLabel(levelLabels[item])}
            </button>
          ))}
        </div>
      )}

      <div id="deck-library-panel" role="tabpanel" aria-labelledby={'deck-tab-' + tab}
        className="paper-card divide-y divide-[var(--border-subtle)] rounded-md px-4">
        {!displayedDecks.length ? (
          <p className="py-6 text-center text-sm text-[var(--ink-muted)]">
            {tab === 'shelf' ? t('No decks in shelf') : t('No decks')}
          </p>
        ) : displayedDecks.map(deck => {
          const isCustom = deck.is_public === false
          const canRemoveFromShelf = tab === 'shelf' && !isCustom && deck.in_shelf === true && (!deck.is_active || decks.length > 1)
          const canAddToShelf = tab === 'catalog' && deck.in_shelf === false
          return (
            <div key={deck.id} className="flex items-center gap-2">
              <button type="button" disabled={saving || deck.is_active}
                className="min-w-0 flex-1 py-4 text-left disabled:opacity-90"
                onClick={() => void onSelectDeck(deck)}>
                <DeckProgress deck={deck} current={deck.is_active} />
              </button>
              {!isDemo && tab === 'shelf' && isCustom && (
                confirmDeleteId === deck.id ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <button type="button" disabled={saving}
                      onClick={() => setConfirmDeleteId(null)}
                      className="px-2 text-sm font-medium text-[var(--ink-muted)] disabled:opacity-50">
                      {t('Cancel')}
                    </button>
                    <button type="button" disabled={saving}
                      aria-label={t('Confirm delete') + ' ' + deck.name}
                      onClick={() => void confirmDelete(deck.id)}
                      className="px-2 text-sm font-semibold text-[var(--accent-danger)] disabled:opacity-50">
                      {t('Confirm')}
                    </button>
                  </div>
                ) : (
                  <button type="button" disabled={saving}
                    aria-label={t('Delete') + ' ' + deck.name}
                    onClick={() => setConfirmDeleteId(deck.id)}
                    className="shrink-0 px-2 text-sm font-medium text-[var(--ink-muted)] disabled:opacity-50">
                    {t('Delete')}
                  </button>
                )
              )}
              {canRemoveFromShelf && (
                <button type="button" disabled={saving}
                  aria-label={t('Remove {0} from shelf', deck.name)}
                  onClick={() => void onRemoveFromShelf(deck.id)}
                  className="shrink-0 px-2 text-sm font-medium text-[var(--ink-muted)] disabled:opacity-50">
                  {t('Remove')}
                </button>
              )}
              {canAddToShelf && (
                <button type="button" disabled={saving}
                  aria-label={t('Add {0} to shelf', deck.name)}
                  onClick={() => void onAddToShelf(deck.id)}
                  className="shrink-0 rounded-pill bg-[var(--surface-terracotta-soft)] px-3.5 text-sm font-semibold text-[var(--accent-terracotta)] disabled:opacity-50">
                  {t('Add')}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
