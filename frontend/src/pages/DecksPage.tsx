import { useCallback, useState, type KeyboardEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { getDecks, listWords, updateDeckSettings, updateWordFlags } from '../api/client'
import { audioPlayer } from '../audio/player'
import { AudioStatus } from '../components/AudioStatus'
import { articleBadge } from '../components/WordDetail'
import { DeckProgress } from '../components/DeckProgress'
import { Icon } from '../components/Icons'
import { LoadState, useLoad } from '../components/LoadState'
import { invalidateStudyCache } from '../session/cache'
import type { DeckSettingsPatch } from '../types/api'

const tabs = [['plan', '词书计划'], ['favorites', '生词本'], ['mastered', '熟词本']] as const
const limits = [['daily_new_limit', '每日新词', 5, 100], ['daily_review_limit', '每日复习', 10, 300]] as const
const limit = 20

export function DecksPage() {
  const [params, setParams] = useSearchParams()
  const tab = tabs.find(([key]) => key === params.get('tab'))?.[0] ?? 'plan'
  const page = Number(params.get('page')) || 1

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
      <div role="tablist" aria-label="词书" className="frost grid grid-cols-3 rounded-md p-1">
        {tabs.map(([key, label], index) => (
          <button key={key} id={key} role="tab" aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
            aria-controls="deck-panel" onKeyDown={event => move(event, index)} onClick={() => setParams({ tab: key })}
            className="rounded-sm text-[var(--ink-muted)] transition-colors aria-selected:bg-white aria-selected:font-semibold aria-selected:text-[var(--ink)]">
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="deck-panel" aria-labelledby={tab} className="flex flex-col gap-3">
        {tab === 'plan' ? <Plan /> : <Words key={tab + page} filter={tab}
          page={Number.isSafeInteger(page) && page > 0 ? page : 1}
          changePage={value => setParams({ tab, page: String(value) })} />}
      </div>
    </>
  )
}

function Plan() {
  const { data, setData, failed, retry } = useLoad(getDecks)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  if (!data) return <LoadState failed={failed} retry={retry} />
  const { decks } = data
  const active = decks.find(deck => deck.is_active)

  async function save(id: number, patch: DeckSettingsPatch) {
    if (saving) return
    setSaving(true)
    setError(false)
    const updated = decks.map(deck => deck.id === id ? { ...deck, ...patch }
      : patch.is_active ? { ...deck, is_active: false } : deck)
    setData({ decks: updated })
    try {
      const confirmed = await updateDeckSettings(id, patch)
      invalidateStudyCache()
      setData({ decks: updated.map(deck => deck.id === id ? confirmed : deck) })
    } catch {
      setData({ decks })
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      {active && <section className="frost rounded-md p-4">
        <h1 className="mb-2 text-xl font-semibold">{active.name}</h1>
        {limits.map(([key, label, step, max]) => (
          <div className="flex items-center justify-between gap-2" key={key}>
            {label}
            <div className="flex items-center tabular-nums">
              <button aria-label={'减少' + label} className="text-xl disabled:opacity-40"
                disabled={saving || active[key] <= step} onClick={() => save(active.id, { [key]: Math.max(step, active[key] - step) })}>−</button>
              <output aria-label={label} className="w-10 text-center font-semibold">{active[key]}</output>
              <button aria-label={'增加' + label} className="text-xl disabled:opacity-40"
                disabled={saving || active[key] >= max} onClick={() => save(active.id, { [key]: Math.min(max, active[key] + step) })}>+</button>
            </div>
          </div>
        ))}
        <button role="switch" aria-checked={active.hide_article_before_answer} disabled={saving}
          className="flex w-full items-center justify-between gap-2 text-left disabled:opacity-50"
          onClick={() => save(active.id, { hide_article_before_answer: !active.hide_article_before_answer })}>
          答题前隐藏 de/het 冠词
          <span className={'w-12 shrink-0 rounded-pill p-1 transition-colors ' +
            (active.hide_article_before_answer ? 'bg-[var(--accent-teal-ink)]' : 'bg-[var(--ink-soft)]')}>
            <span className={'block size-5 rounded-pill bg-white transition-transform ' +
              (active.hide_article_before_answer ? 'translate-x-5' : '')} />
          </span>
        </button>
      </section>}
      {error && <p role="alert" className="text-[var(--accent-danger)]">未能保存词书设置，请重试</p>}
      <section className="frost divide-y divide-black/10 rounded-md px-4">
        {decks.map(deck => (
          <button key={deck.id} disabled={saving || deck.is_active} className="block w-full py-4 text-left"
            onClick={() => save(deck.id, { is_active: true })}>
            <DeckProgress deck={deck} current={deck.is_active} />
          </button>
        ))}
      </section>
    </>
  )
}

type WordsProps = {
  filter: 'favorites' | 'mastered'
  page: number
  changePage: (value: number) => void
}

function Words({ filter, page, changePage }: WordsProps) {
  const load = useCallback(() => listWords(filter, { page, limit }), [filter, page])
  const { data, failed, retry, setData } = useLoad(load)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const favorites = filter === 'favorites'
  if (!data) return <LoadState failed={failed} retry={retry} />
  const { items, total } = data

  async function remove(id: number) {
    setBusy(true)
    setError(false)
    try {
      await updateWordFlags(id, favorites ? { is_favorite: false } : { mastered: false })
      invalidateStudyCache()
      if (items.length === 1 && page > 1) changePage(page - 1)
      else if (total > page * limit) setData(await load())
      else setData({ items: items.filter(item => item.id !== id), total: total - 1, page, limit })
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="frost rounded-md px-4">
      {error && <p role="alert" className="py-3 text-[var(--accent-danger)]">未能更新单词，请重试</p>}
      {!items.length && <p className="py-6 text-center">{page > 1 ? '本页暂无单词' : favorites ? '还没有收藏单词' : '还没有熟词'}</p>}
      <ul className="divide-y divide-black/10">
        {items.map(word => {
          const url = word.audio_word_url
          return (
            <li key={word.id} className="flex items-center gap-2 py-3">
              <div className="min-w-0 flex-1 wrap-anywhere">
                <p lang="nl" className="text-lg font-semibold">
                  {word.article && <span className={articleBadge + ' mr-2'}>{word.article}</span>}
                  {word.lemma}
                </p>
                <p lang="en" className="text-sm text-[var(--ink-muted)]">{word.senses[0]?.en}</p>
                <AudioStatus url={url} />
              </div>
              {url && <button className="grid place-items-center" aria-label={'播放 ' + word.lemma}
                onClick={() => void audioPlayer.play(url)}><Icon name="sound" /></button>}
              <button className="shrink-0 text-sm font-medium underline disabled:opacity-50" disabled={busy} onClick={() => remove(word.id)}>
                {favorites ? '取消收藏' : '恢复学习'}
              </button>
            </li>
          )
        })}
      </ul>
      {(total > limit || page > 1) && <div className="flex items-center justify-between py-2">
        <button disabled={busy || page <= 1} className="disabled:opacity-50" onClick={() => changePage(page - 1)}>上一页</button>
        <span>{page} / {Math.max(1, Math.ceil(total / limit))}</span>
        <button disabled={busy || page * limit >= total} className="disabled:opacity-50" onClick={() => changePage(page + 1)}>下一页</button>
      </div>}
    </section>
  )
}
