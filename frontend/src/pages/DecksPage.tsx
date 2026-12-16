import { useCallback, useState, type KeyboardEvent } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { listWords, updateWordFlags } from '../api/client'
import { audioPlayer } from '../audio/player'
import { AddToDeckSheet } from '../components/AddToDeckSheet'
import { AudioStatus } from '../components/AudioStatus'
import { Icon } from '../components/Icons'
import { LoadState, useLoad } from '../components/LoadState'
import { ArticlePill } from '../components/WordDetail'
import { recordStudyMutation } from '../session/cache'
import type { Word, WordListFilter } from '../types/api'

const tabs = [
  ['favorites', 'Favorites'],
  ['learned', 'Learned'],
  ['mastered', 'Mastered'],
] as const
const limit = 20

const emptyMessages: Record<WordListFilter, string> = {
  favorites: 'No favorite words yet',
  learned: 'No learned words yet',
  weak: 'No weak words yet',
  mastered: 'No mastered words yet',
}

export function DecksPage({ userId }: { userId?: number } = {}) {
  const [params, setParams] = useSearchParams()
  if (params.get('tab') === 'plan') return <Navigate to="/stats" replace />
  const tab = tabs.find(([key]) => key === params.get('tab'))?.[0] ?? 'favorites'
  const rawPage = Number(params.get('page')) || 1
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }
    if (!Object.hasOwn(next, event.key)) return
    event.preventDefault()
    const offset = next[event.key as keyof typeof next]
    const key = tabs[(offset + tabs.length) % tabs.length][0]
    document.getElementById(key)?.focus()
    setParams({ tab: key })
  }

  return (
    <>
      <div className="flex justify-center pt-1">
        <div role="tablist" aria-label="Content" className="grid w-full max-w-sm grid-cols-3 rounded-pill bg-[var(--surface-muted)] p-1">
          {tabs.map(([key, label], index) => (
            <button key={key} id={key} role="tab" aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
              aria-controls="content-panel" onKeyDown={event => move(event, index)} onClick={() => setParams({ tab: key })}
              className="rounded-pill px-3 text-sm text-[var(--ink-muted)] transition-colors aria-selected:bg-[var(--surface-card)] aria-selected:font-semibold aria-selected:text-[var(--ink)] aria-selected:shadow-xs">
              {label}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" id="content-panel" aria-labelledby={tab} className="flex flex-col gap-3">
        <Words key={tab + page} filter={tab} page={page} userId={userId}
          changePage={value => setParams({ tab, page: String(value) })} />
      </div>
    </>
  )
}

type WordsProps = {
  filter: WordListFilter
  page: number
  userId?: number
  changePage: (value: number) => void
}

function Words({ filter, page, userId, changePage }: WordsProps) {
  const load = useCallback(() => listWords(filter, { page, limit }), [filter, page])
  const { data, failed, retry, setData } = useLoad(load)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [deckSheetWord, setDeckSheetWord] = useState<Word | null>(null)
  if (!data) return <LoadState failed={failed} retry={retry} />
  const { items, total } = data

  async function remove(id: number) {
    setBusy(true)
    setError(false)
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
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  async function toggleFavorite(word: Word) {
    setBusy(true)
    setError(false)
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
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <section className="paper-card rounded-md px-4">
      {error && <p role="alert" className="py-3 text-sm text-[var(--accent-danger)]">Could not update word. Try again.</p>}
      {!items.length && (
        <p className="py-8 text-center text-sm text-[var(--ink-muted)]">
          {page > 1 ? 'No words on this page' : emptyMessages[filter]}
        </p>
      )}
      <ul className="divide-y divide-[var(--border-subtle)]">
        {items.map(word => {
          const url = word.audio_word_url
          return (
            <li key={word.id} className="flex items-center gap-3 py-3.5">
              <div className="min-w-0 flex-1 wrap-anywhere">
                <div className="flex flex-wrap items-center gap-2">
                  <span lang="nl" className="text-lg font-semibold">{word.lemma}</span>
                  {word.article && <ArticlePill article={word.article} />}
                </div>
                {word.senses[0]?.en && <p lang="en" className="mt-0.5 text-sm text-[var(--ink-muted)]">{word.senses[0].en}</p>}
                <AudioStatus url={url} />
              </div>
              {url && (
                <button type="button" className="grid place-items-center text-[var(--ink-muted)]"
                  aria-label={'Play ' + word.lemma} onClick={() => void audioPlayer.play(url)}>
                  <Icon name="sound" size={20} />
                </button>
              )}
              <button type="button" className="grid place-items-center text-[var(--ink-muted)]"
                aria-label={'Add ' + word.lemma + ' to deck'} onClick={() => setDeckSheetWord(word)}>
                <Icon name="plus" size={20} />
              </button>
              {filter === 'learned' ? (
                <button type="button" aria-label={word.is_favorite ? 'Remove favorite' : 'Add favorite'}
                  aria-pressed={word.is_favorite} disabled={busy} onClick={() => void toggleFavorite(word)}
                  className={'grid place-items-center disabled:opacity-50 ' +
                    (word.is_favorite ? 'text-[var(--accent-amber)] [&_svg]:fill-[var(--accent-amber-bar)]' : 'text-[var(--ink-soft)]')}>
                  <Icon name="star" size={20} />
                </button>
              ) : (
                <button type="button" className="shrink-0 px-2 text-sm font-medium text-[var(--ink-muted)] underline disabled:opacity-50"
                  disabled={busy} onClick={() => void remove(word.id)}>
                  {filter === 'favorites' ? 'Remove' : 'Restore'}
                </button>
              )}
            </li>
          )
        })}
      </ul>
      {(total > limit || page > 1) && (
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] py-2 text-sm">
          <button type="button" disabled={busy || page <= 1} className="px-2 font-medium disabled:opacity-40"
            onClick={() => changePage(page - 1)}>Previous</button>
          <span className="text-[var(--ink-muted)] tabular-nums">{page} / {Math.max(1, Math.ceil(total / limit))}</span>
          <button type="button" disabled={busy || page * limit >= total} className="px-2 font-medium disabled:opacity-40"
            onClick={() => changePage(page + 1)}>Next</button>
        </div>
      )}
    </section>
      {deckSheetWord && <AddToDeckSheet word={deckSheetWord} userId={userId} onClose={() => setDeckSheetWord(null)} />}
    </>
  )
}
