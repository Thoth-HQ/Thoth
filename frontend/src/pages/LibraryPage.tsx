import { useT, localizeLabel, gloss, writeError } from '../i18n/messages'
import { useIsDemo } from '../session/demoMode'
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import {
  deleteSentence, listSentences, listWordNotes, listWords, saveWordNote,
  searchCorpus, searchDictionary, updateWordFlags,
} from '../api/client'
import { audioPlayer } from '../audio/player'
import { AddToDeckSheet } from '../components/AddToDeckSheet'
import { AudioStatus } from '../components/AudioStatus'
import { CorpusExamples, useCorpusFeed } from '../components/CorpusExamples'
import { DecksSection } from '../components/DecksSection'
import { ExportSheet } from '../components/ExportSheet'
import { Icon } from '../components/Icons'
import { LoadState, useLoad } from '../components/LoadState'
import { LookupSheet } from '../components/LookupSheet'
import { PaperRow } from '../components/PaperRow'
import { ArticlePill } from '../components/WordDetail'
import { invalidateLearnSession, recordStudyMutation } from '../session/cache'
import { removeSavedSentenceLocal, setWordNoteLocal } from '../session/extrasStore'
import type { DictionarySearchItem, ExportScope, Word, WordListFilter } from '../types/api'

const CapturesSection = lazy(() => import('../components/CapturesSection').then(m => ({ default: m.CapturesSection })))

const saved = [
  ['words', 'Words', 'star'],
  ['sentences', 'Sentences', 'quote'],
  ['notes', 'Notes', 'note'],
  ['captures', 'Captures', 'photo'],
] as const
const tabs = [
  ['favorites', 'Favorites'],
  ['learned', 'Learned'],
  ['mastered', 'Mastered'],
] as const
const limit = 20

const emptyMessages: Record<WordListFilter, string> = {
  favorites: 'No favorite words yet',
  learned: 'No learned words yet',
  mastered: 'No mastered words yet',
}

function LibraryHub({ onPickPhoto }: { onPickPhoto: () => void }) {
  const t = useT()
  const actionClass = 'paper-card flex min-h-[92px] flex-col items-start gap-3 rounded-md p-4 font-semibold'
  return (
    <div className="grid gap-4 md:grid-cols-2 md:items-start">
      <div className="grid grid-cols-2 gap-2.5">
        <button type="button" className={actionClass} onClick={onPickPhoto}>
          <span className="text-[var(--accent-terracotta)]"><Icon name="camera" size={22} /></span>
          {t('Capture')}
        </button>
        <Link to="?view=decks" className={actionClass}>
          <span className="text-[var(--accent-noun)]"><Icon name="decks" size={22} /></span>
          {t('Decks')}
        </Link>
      </div>
      <section>
        <h2 className="mb-2 px-1 text-[15px] font-semibold text-[var(--ink-muted)]">{t('Saved')}</h2>
        <div className="paper-card divide-y divide-[var(--border-subtle)] rounded-md">
          {saved.map(([view, label, icon]) => (
            <Link key={view} className="block" to={view === 'words' ? '?view=words&tab=favorites' : '?view=' + view}>
              <PaperRow icon={icon} iconTone={view === 'words' ? 'text-[var(--accent-amber)]' : undefined} label={localizeLabel(label)} />
            </Link>
          ))}
        </div>
      </section>
    </div>
  )
}

export function LibraryPage({ userId }: { userId: number }) {
  const t = useT()
  const [params, setParams] = useSearchParams()
  const [exportOpen, setExportOpen] = useState(false)
  const [lookupToken, setLookupToken] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)
  const [newCaptureFile, setNewCaptureFile] = useState<File | null>(null)
  const captureInputRef = useRef<HTMLInputElement>(null)
  const rawView = params.get('view')
  const wordTab = tabs.find(([key]) => key === params.get('tab'))?.[0]
  const savedView = saved.find(([key]) => key === rawView)
  const section = rawView === 'decks' ? 'decks' : savedView?.[0] ?? (wordTab ? 'words' : null)
  const title = section === 'decks' ? t('Decks') : savedView?.[1] ?? (wordTab ? t('Words') : t('Library'))
  const tab = wordTab ?? 'favorites'
  const rawPage = Number(params.get('page')) || 1
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1
  const defaultExportScope: ExportScope = section === 'sentences' ? 'sentences' : section === 'notes' ? 'notes' : tab

  useEffect(() => {
    setLookupToken('')
    setExportOpen(false)
    if (section !== 'captures') setNewCaptureFile(null)
  }, [section])

  const changeCapturesPage = useCallback((value: number) => {
    setParams({ view: 'captures', page: String(value) })
  }, [setParams])

  if (params.get('tab') === 'plan') return <Navigate to="/me" replace />

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }
    if (!Object.hasOwn(next, event.key)) return
    event.preventDefault()
    const offset = next[event.key as keyof typeof next]
    const key = tabs[(offset + tabs.length) % tabs.length][0]
    document.getElementById(key)?.focus()
    setParams({ tab: key })
  }

  function pickPhoto() {
    captureInputRef.current?.click()
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setNewCaptureFile(file)
    if (section !== 'captures') setParams({ view: 'captures' })
  }

  return (
    <>
      <header>
        {section && (
          <Link to="/library" aria-label={t('Back to Library')} className="inline-flex min-h-[44px] items-center gap-1 font-medium">
            <Icon name="back" size={18} /> {t('Library')}
          </Link>
        )}
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-3xl font-bold tracking-tight">{localizeLabel(title)}</h1>
          {section === 'captures' ? (
            <button type="button" aria-label={t('New capture')} onClick={pickPhoto}
              className="grid min-h-[44px] min-w-[44px] place-items-center rounded-pill bg-[var(--action-primary)] text-white">
              <Icon name="camera" size={18} />
            </button>
          ) : section && section !== 'decks' && (
            <button type="button" aria-label={t('Export data')} onClick={() => setExportOpen(true)}
              className="grid min-h-[44px] min-w-[44px] place-items-center rounded-pill bg-[var(--surface-muted)]">
              <Icon name="download" size={18} />
            </button>
          )}
        </div>
      </header>
      {(!section || section === 'captures') && (
        <input ref={captureInputRef} type="file" accept="image/*" aria-label={t('Choose capture photo')}
          hidden onChange={handleFileChange} />
      )}
      {(!section || section === 'words') && <DictionarySearchBar onLookup={setLookupToken} />}
      {!section && <LibraryHub onPickPhoto={pickPhoto} />}
      {section === 'decks' && <DecksSection userId={userId} onActiveDeckChange={invalidateLearnSession} />}
      {section === 'words' && (
        <>
          <div className="flex justify-center">
            <div role="tablist" aria-label={t('Word filters')} className="grid w-full max-w-sm grid-cols-4 gap-1 rounded-pill bg-[var(--surface-muted)] p-1">
              {tabs.map(([key, label], index) => (
                <button key={key} id={key} role="tab" aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
                  aria-controls="content-panel" onKeyDown={event => move(event, index)} onClick={() => setParams({ tab: key })}
                  className="rounded-pill px-1 text-xs text-[var(--ink-muted)] transition-colors sm:text-sm aria-selected:bg-[var(--surface-card)] aria-selected:font-semibold aria-selected:text-[var(--ink)] aria-selected:shadow-xs">
                  {localizeLabel(label)}
                </button>
              ))}
            </div>
          </div>
          <div role="tabpanel" id="content-panel" aria-labelledby={tab} className="flex flex-col gap-3">
            <Words key={`${tab}:${page}:${refreshTick}`} filter={tab} page={page} userId={userId}
              onLookup={setLookupToken} changePage={value => setParams({ tab, page: String(value) })} />
          </div>
        </>
      )}
      {section === 'sentences' && (
        <SavedSentences key={page} page={page} userId={userId}
          changePage={value => setParams({ view: 'sentences', page: String(value) })} />
      )}
      {section === 'notes' && (
        <WordNotes key={page} page={page} onLookup={setLookupToken}
          changePage={value => setParams({ view: 'notes', page: String(value) })} />
      )}
      {section === 'captures' && (
        <Suspense fallback={<div className="min-h-16" aria-hidden="true" />}>
          <CapturesSection userId={userId} page={page} newFile={newCaptureFile}
            onClearNewFile={() => setNewCaptureFile(null)} onPickPhoto={pickPhoto}
            changePage={changeCapturesPage} />
        </Suspense>
      )}
      {lookupToken && (
        <LookupSheet token={lookupToken} userId={userId} onClose={() => setLookupToken('')}
          onWordChanged={() => setRefreshTick(value => value + 1)} />
      )}
      {exportOpen && <ExportSheet defaultScope={defaultExportScope} onClose={() => setExportOpen(false)} />}
    </>
  )
}

function DictionarySearchBar({ onLookup }: { onLookup: (token: string) => void }) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<DictionarySearchItem[] | null>(null)
  const [searchError, setSearchError] = useState(false)
  const trimmed = query.trim()

  useEffect(() => {
    if ([...trimmed].length < 2) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void searchDictionary(trimmed, 8, controller.signal)
        .then(res => {
          if (controller.signal.aborted) return
          setSearchError(false)
          setResults(res.items)
        })
        .catch(() => {
          if (controller.signal.aborted) return
          setSearchError(true)
          setResults(null)
        })
    }, 180)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [trimmed])

  function handleInputChange(next: string) {
    setQuery(next)
    setSearchError(false)
    if ([...next.trim()].length < 2) setResults(null)
  }

  function clear() {
    setQuery('')
    setResults(null)
    setSearchError(false)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (trimmed) onLookup(trimmed)
  }

  return (
    <div className="flex flex-col gap-2">
      <form onSubmit={submit} className="paper-card flex min-h-12 items-center rounded-md pr-2">
        <button type="submit" aria-label={t('Look up')}
          className="grid min-h-[44px] min-w-[44px] place-items-center text-[var(--ink-soft)]">
          <Icon name="search" size={18} />
        </button>
        <input type="search" aria-label={t('Look up Dutch word')} placeholder={t('Search words')}
          value={query} onChange={event => handleInputChange(event.target.value)}
          className="min-w-0 flex-1 rounded-sm bg-transparent py-2 text-base text-[var(--ink)] placeholder:text-[var(--ink-soft)]" />
        {query && (
          <button type="button" onClick={clear} className="min-h-[44px] px-2 text-sm font-medium text-[var(--ink-muted)]">
            {t('Clear')}
          </button>
        )}
      </form>
      {(searchError || results !== null) && (
        <section className="paper-card rounded-md px-4">
          {searchError ? (
            <p role="alert" className="py-3 text-sm text-[var(--accent-danger)]">{t('Search failed. Try again.')}</p>
          ) : results && results.length === 0 ? (
            <p className="py-4 text-center text-sm text-[var(--ink-muted)]">{t('No dictionary matches')}</p>
          ) : results ? (
            <ul aria-label={t('Dictionary matches')} className="divide-y divide-[var(--border-subtle)]">
              {results.map(item => (
                <li key={item.lemma}>
                  <button type="button" onClick={() => onLookup(item.lemma)}
                    className="flex min-h-[44px] w-full flex-col justify-center py-3 text-left">
                    <span className="flex flex-wrap items-center gap-2">
                      <span lang="nl" className="font-semibold text-[var(--ink)]">{item.lemma}</span>
                      {item.article && <ArticlePill article={item.article} />}
                      {item.pos && <span className="text-xs text-[var(--ink-soft)]">{localizeLabel(item.pos)}</span>}
                      {item.matched_form && (
                        <span className="rounded-pill bg-[var(--surface-muted)] px-2 py-0.5 text-xs text-[var(--ink-muted)]">
                          {t('from')} {item.matched_form}
                        </span>
                      )}
                    </span>
                    {gloss(item) && <span className="mt-0.5 line-clamp-1 text-sm text-[var(--ink-muted)]">{gloss(item)}</span>}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      )}
    </div>
  )
}

function Pager({ page, total, busy, onChange }: { page: number; total: number; busy: boolean; onChange: (value: number) => void }) {
  const t = useT()
  if (total <= limit && page <= 1) return null
  return (
    <div className="flex items-center justify-between border-t border-[var(--border-subtle)] py-2 text-sm">
      <button type="button" disabled={busy || page <= 1} className="px-2 font-medium disabled:opacity-40"
        onClick={() => onChange(page - 1)}>{t('Previous')}</button>
      <span className="text-[var(--ink-muted)] tabular-nums">{page} / {Math.max(1, Math.ceil(total / limit))}</span>
      <button type="button" disabled={busy || page * limit >= total} className="px-2 font-medium disabled:opacity-40"
        onClick={() => onChange(page + 1)}>{t('Next')}</button>
    </div>
  )
}

type WordsProps = {
  filter: WordListFilter
  page: number
  userId?: number
  onLookup: (token: string) => void
  changePage: (value: number) => void
}

function Words({ filter, page, userId, onLookup, changePage }: WordsProps) {
  const t = useT()
  const isDemo = useIsDemo()
  const load = useCallback(() => listWords(filter, { page, limit }), [filter, page])
  const { data, failed, retry, setData } = useLoad(load)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [deckSheetWord, setDeckSheetWord] = useState<Word | null>(null)
  if (!data) return <LoadState failed={failed} retry={retry} />
  const { items, total } = data

  async function remove(id: number) {
    setBusy(true)
    setError('')
    try {
      const result = await updateWordFlags(id, filter === 'favorites' ? { is_favorite: false } : { mastered: false })
      recordStudyMutation({
        word_id: result.word_id ?? id,
        status: result.status,
        is_favorite: result.is_favorite,
        sync_seq: result.sync_seq,
      })
      if (items.length === 1 && page > 1) changePage(page - 1)
      else if (total > page * limit) setData(await load())
      else setData({ items: items.filter(item => item.id !== id), total: total - 1, page, limit })
    } catch (reason) {
      setError(writeError(reason, t('Could not update word. Try again.')))
    } finally {
      setBusy(false)
    }
  }

  async function toggleFavorite(word: Word) {
    setBusy(true)
    setError('')
    try {
      const result = await updateWordFlags(word.id, { is_favorite: !word.is_favorite })
      recordStudyMutation({
        word_id: result.word_id ?? word.id,
        status: result.status,
        is_favorite: result.is_favorite,
        sync_seq: result.sync_seq,
      })
      setData({
        ...data!,
        items: items.map(item => item.id === word.id ? { ...item, is_favorite: result.is_favorite } : item),
      })
    } catch (reason) {
      setError(writeError(reason, t('Could not update word. Try again.')))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <section className="paper-card rounded-md px-4">
      {error && <p role="alert" className="py-3 text-sm text-[var(--accent-danger)]">{error}</p>}
      {!items.length && (
        <p className="py-8 text-center text-sm text-[var(--ink-muted)]">
          {page > 1 ? t('No words on this page') : localizeLabel(emptyMessages[filter])}
        </p>
      )}
      <ul className="divide-y divide-[var(--border-subtle)]">
        {items.map(word => {
          const url = word.audio_word_url
          return (
            <li key={word.id} className="flex items-center gap-3 py-3.5">
              <div className="min-w-0 flex-1 wrap-anywhere">
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => onLookup(word.lemma)}
                    className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-2 text-left">
                    <span lang="nl" className="text-lg font-semibold">{word.lemma}</span>
                    {word.article && <ArticlePill article={word.article} />}
                  </button>
                </div>
                {gloss(word.senses[0]) && <p className="mt-0.5 text-sm text-[var(--ink-muted)]">{gloss(word.senses[0])}</p>}
                <AudioStatus url={url} text={word.lemma} />
              </div>
              <button type="button" className="grid place-items-center text-[var(--ink-muted)]"
                aria-label={t('Play') + ' ' + word.lemma} onClick={() => void audioPlayer.play(url, { text: word.lemma })}>
                <Icon name="sound" size={20} />
              </button>
              {!isDemo && <button type="button" className="grid place-items-center text-[var(--ink-muted)]"
                aria-label={t('Add {0} to deck', word.lemma)} onClick={() => setDeckSheetWord(word)}>
                <Icon name="plus" size={20} />
              </button>}
              {filter === 'learned' ? (
                <button type="button" aria-label={word.is_favorite ? t('Remove favorite') : t('Add favorite')}
                  aria-pressed={word.is_favorite} disabled={busy} onClick={() => void toggleFavorite(word)}
                  className={'grid place-items-center disabled:opacity-50 ' +
                    (word.is_favorite ? 'text-[var(--accent-amber)] [&_svg]:fill-[var(--accent-amber-bar)]' : 'text-[var(--ink-soft)]')}>
                  <Icon name="star" size={20} />
                </button>
              ) : (
                <button type="button" className="shrink-0 px-2 text-sm font-medium text-[var(--ink-muted)] underline disabled:opacity-50"
                  disabled={busy} onClick={() => void remove(word.id)}>
                  {filter === 'favorites' ? t('Remove') : t('Restore')}
                </button>
              )}
            </li>
          )
        })}
      </ul>
      <Pager page={page} total={total} busy={busy} onChange={changePage} />
    </section>
      {deckSheetWord && <AddToDeckSheet word={deckSheetWord} userId={userId} onClose={() => setDeckSheetWord(null)} />}
    </>
  )
}

function SavedSentences({ page, userId, changePage }: { page: number; userId?: number; changePage: (value: number) => void }) {
  const t = useT()
  const isDemo = useIsDemo()
  const load = useCallback(() => listSentences(page, limit), [page])
  const { data, failed, retry, setData } = useLoad(load)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [queryInput, setQueryInput] = useState('')
  const [activeQuery, setActiveQuery] = useState('')
  const [lookupToken, setLookupToken] = useState('')
  const feed = useCorpusFeed(
    activeQuery.length > 0,
    (register, offset) => searchCorpus(activeQuery, { register, limit: 10, offset }),
    activeQuery,
  )

  function submitSearch(event: FormEvent) {
    event.preventDefault()
    const trimmed = queryInput.trim()
    setQueryInput(trimmed)
    if (trimmed) {
      setActiveQuery(trimmed)
      return
    }
    if (activeQuery) {
      setActiveQuery('')
      retry()
    }
  }

  function clearSearch() {
    setQueryInput('')
    if (activeQuery) {
      setActiveQuery('')
      retry()
    }
  }

  async function remove(id: number, nl: string) {
    if (!data) return
    setBusy(true)
    setError('')
    try {
      await deleteSentence(id)
      removeSavedSentenceLocal(nl)
      if (data.items.length === 1 && page > 1) changePage(page - 1)
      else if (data.total > page * limit) setData(await load())
      else setData({ items: data.items.filter(item => item.id !== id), total: data.total - 1, page, limit })
    } catch (reason) {
      setError(writeError(reason, t('Could not update sentence. Try again.')))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <form onSubmit={submitSearch} className="paper-card flex items-center gap-2 rounded-md p-2">
        <input type="search" aria-label={t('Search Dutch examples')} placeholder={t('Search Dutch phrases')}
          value={queryInput} onChange={event => setQueryInput(event.target.value)}
          className="min-w-0 flex-1 rounded-sm bg-transparent px-2 py-2 text-base text-[var(--ink)] placeholder:text-[var(--ink-soft)]" />
        {(queryInput || activeQuery) && (
          <button type="button" onClick={clearSearch}
            className="min-h-[44px] px-2 text-sm font-medium text-[var(--ink-muted)]">
            {t('Clear')}
          </button>
        )}
        <button type="submit" aria-label={t('Search')}
          className="grid min-h-[44px] min-w-[44px] place-items-center rounded-sm bg-[var(--action-primary)] text-white">
          <Icon name="search" size={18} />
        </button>
      </form>
      {activeQuery ? (
        <section className="paper-card rounded-md px-4 py-3">
          <CorpusExamples {...feed} onRegisterChange={feed.setRegister} onRetry={feed.retry}
            onLoadMore={feed.loadMore} onLookup={setLookupToken} />
        </section>
      ) : !data ? (
        <LoadState failed={failed} retry={retry} />
      ) : (
        <>
          {data.items.some(item => item.word_id !== null || (item.target_forms?.length ?? 0) > 0) && (
            <Link to="/practice/cloze?source=sentences&from=library-sentences" onClick={audioPlayer.unlock}
              className="paper-card flex min-h-12 items-center justify-between gap-2 rounded-md px-4 py-3 text-sm font-semibold text-[var(--accent-noun)]">
              <span>{t('Practice cloze')}</span>
              <Icon name="chevronRight" size={18} />
            </Link>
          )}
          <section className="paper-card rounded-md px-4">
            {error && <p role="alert" className="py-3 text-sm text-[var(--accent-danger)]">{error}</p>}
            {!data.items.length && (
              <p className="py-8 text-center text-sm text-[var(--ink-muted)]">
                {page > 1 ? t('No sentences on this page') : t('No saved sentences yet')}
              </p>
            )}
            <ul className="divide-y divide-[var(--border-subtle)]">
              {data.items.map(item => {
                const canCloze = item.word_id !== null || (item.target_forms?.length ?? 0) > 0
                return (
                  <li key={item.id} className="flex items-center gap-3 py-3.5">
                    <div className="min-w-0 flex-1 wrap-anywhere">
                      <p lang="nl" className="text-base font-semibold">{item.nl}</p>
                      {gloss(item) && <p className="mt-0.5 text-sm text-[var(--ink-muted)]">{gloss(item)}</p>}
                      <AudioStatus url={item.audio_url} text={item.nl} />
                    </div>
                    {canCloze && (
                      <Link to={`/practice/cloze?source=sentences&sentence_id=${item.id}&from=library-sentences`}
                        onClick={audioPlayer.unlock}
                        className="inline-flex min-h-[44px] shrink-0 items-center px-2 text-sm font-semibold text-[var(--accent-noun)]">
                        {t('Cloze')}
                      </Link>
                    )}
                    <button type="button" className="grid place-items-center text-[var(--ink-muted)]"
                      aria-label={t('Play sentence')} onClick={() => void audioPlayer.play(item.audio_url, { text: item.nl })}>
                      <Icon name="sound" size={20} />
                    </button>
                    {!isDemo && <button type="button" className="shrink-0 px-2 text-sm font-medium text-[var(--ink-muted)] underline disabled:opacity-50"
                      disabled={busy} onClick={() => void remove(item.id, item.nl)}>
                      {t('Remove')}
                    </button>}
                  </li>
                )
              })}
            </ul>
            <Pager page={page} total={data.total} busy={busy} onChange={changePage} />
          </section>
        </>
      )}
      {lookupToken && <LookupSheet token={lookupToken} userId={userId} onClose={() => setLookupToken('')} />}
    </>
  )
}

function WordNotes({ page, onLookup, changePage }: { page: number; onLookup: (token: string) => void; changePage: (value: number) => void }) {
  const t = useT()
  const isDemo = useIsDemo()
  const load = useCallback(() => listWordNotes(page, limit), [page])
  const { data, failed, retry, setData } = useLoad(load)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!data) return <LoadState failed={failed} retry={retry} />
  const { items, total } = data

  async function clear(wordId: number) {
    setBusy(true)
    setError('')
    try {
      await saveWordNote(wordId, '')
      setWordNoteLocal(wordId, '')
      if (items.length === 1 && page > 1) changePage(page - 1)
      else if (total > page * limit) setData(await load())
      else setData({ items: items.filter(item => item.word_id !== wordId), total: total - 1, page, limit })
    } catch (reason) {
      setError(writeError(reason, t('Could not update note. Try again.')))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="paper-card rounded-md px-4">
      {error && <p role="alert" className="py-3 text-sm text-[var(--accent-danger)]">{error}</p>}
      {!items.length && (
        <p className="py-8 text-center text-sm text-[var(--ink-muted)]">
          {page > 1 ? t('No notes on this page') : t('No word notes yet')}
        </p>
      )}
      <ul className="divide-y divide-[var(--border-subtle)]">
        {items.map(item => (
          <li key={item.word_id} className="flex items-center gap-3 py-3.5">
            <div className="min-w-0 flex-1 wrap-anywhere">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => onLookup(item.lemma)}
                  className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-2 text-left">
                  <span lang="nl" className="text-lg font-semibold">{item.lemma}</span>
                  {item.article && <ArticlePill article={item.article} />}
                </button>
              </div>
              {gloss(item) && <p className="mt-0.5 text-sm text-[var(--ink-muted)]">{gloss(item)}</p>}
              <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--ink)]">{item.note}</p>
              <AudioStatus url={item.audio_word_url} text={item.lemma} />
            </div>
            <button type="button" className="grid place-items-center text-[var(--ink-muted)]"
              aria-label={t('Play') + ' ' + item.lemma} onClick={() => void audioPlayer.play(item.audio_word_url, { text: item.lemma })}>
              <Icon name="sound" size={20} />
            </button>
            {!isDemo && <button type="button" className="shrink-0 px-2 text-sm font-medium text-[var(--ink-muted)] underline disabled:opacity-50"
              disabled={busy} onClick={() => void clear(item.word_id)}>
              {t('Clear')}
            </button>}
          </li>
        ))}
      </ul>
      <Pager page={page} total={total} busy={busy} onChange={changePage} />
    </section>
  )
}
