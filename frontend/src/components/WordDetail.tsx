import { useT, localizeLabel, gloss, pickText, writeError } from '../i18n/messages'
import { useIsDemo } from '../session/demoMode'
import { useId, useState } from 'react'
import { Link, useInRouterContext } from 'react-router-dom'
import { getWordExamples } from '../api/client'
import { audioPlayer } from '../audio/player'
import { saveNote, toggleSavedSentence, useSavedSentenceId, useWordNote } from '../session/extrasStore'
import { usePreferences } from '../session/preferences'
import type { Word, WordExample, WordSense } from '../types/api'
import { CorpusExamples, useCorpusFeed } from './CorpusExamples'
import { ExampleSentence, type Lookup } from './ExampleSentence'
import { AudioStatus } from './AudioStatus'
import { Icon } from './Icons'
import { MasteryDots, type Mastery } from './MasteryDots'

export const scrollArea = 'flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto wrap-anywhere pb-2 [&>*]:shrink-0'

export function ArticlePill({ article }: { article: string }) {
  const { articleColors } = usePreferences()
  const tone = !articleColors
    ? 'bg-[var(--surface-muted)] text-[var(--ink-muted)]'
    : article === 'de'
      ? 'bg-[var(--surface-de)] text-[var(--accent-noun)]'
      : article === 'het'
        ? 'bg-[var(--surface-het)] text-[var(--accent-amber)]'
        : 'bg-[var(--surface-muted)] text-[var(--ink-muted)]'
  return (
    <span className={'inline-flex shrink-0 items-center rounded-pill px-2.5 py-0.5 text-sm font-semibold leading-5 ' + tone}>
      {article}
    </span>
  )
}

type HeadProps = { word: Word; lit?: Mastery; detail?: boolean; showArticle?: boolean; onAddToDeck?: () => void }

export function WordHead({ word, lit, detail, showArticle, onAddToDeck }: HeadProps) {
  const t = useT()
  const isDemo = useIsDemo()
  const { syllableBreaks } = usePreferences()
  const url = word.audio_word_url
  const headword = detail && syllableBreaks && word.syllables ? word.syllables : word.lemma
  return (
    <div className="px-2 py-3">
      <div className="flex items-center gap-3">
        <h1 lang="nl" className="min-w-0 text-3xl font-bold sm:text-4xl md:text-5xl">{headword}</h1>
        {showArticle && word.article && <ArticlePill article={word.article} />}
        {lit !== undefined && <span className="ml-auto shrink-0"><MasteryDots lit={lit} /></span>}
      </div>
      {detail && !!word.variants?.length && <p lang="nl" className="mt-2">{word.variants.join(', ')}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-3 text-[var(--ink-muted)]">
        <button aria-label={t('Play') + ' ' + word.lemma} onClick={() => void audioPlayer.play(url, { text: word.lemma })}
          className="frost frost-strong flex min-h-[44px] items-center gap-1.5 rounded-pill px-4 text-sm font-medium text-[var(--ink)]">
          <Icon name="sound" size={16} /> NL
        </button>
        {!isDemo && detail && onAddToDeck && <button type="button" aria-label={t('Add to deck')} onClick={onAddToDeck}
          className="frost frost-strong flex min-h-[44px] items-center gap-1.5 rounded-pill px-3.5 text-sm font-medium text-[var(--ink)]">
          <Icon name="plus" size={16} /> {t('Deck')}
        </button>}
        {word.ipa && <span className="text-sm text-[var(--ink-muted)]">{word.ipa}</span>}
        <AudioStatus url={url} text={word.lemma} />
      </div>
    </div>
  )
}

function Grammar({ word }: { word: Word }) {
  const t = useT()
  const verb = word.conjugations
  let nounRow, verbRow
  if (word.article || word.plural) {
    nounRow = <div className="flex items-center gap-3" lang="nl">
      {word.article && <ArticlePill article={word.article} />}
      {word.plural && <span>{t('pl.')} {localizeLabel(word.plural)}</span>}
    </div>
  }
  if (verb) {
    const forms = [[t('Present'), verb.present_sg], [t('Past sg.'), verb.past_sg],
      [t('Past pl.'), verb.past_pl], [t('Participle'), verb.past_participle]]
    verbRow = <div className={nounRow ? 'border-t border-black/10 pt-3' : undefined}>
      <p className="flex flex-wrap items-center gap-3">
        <span>{verb.is_separable ? t('Separable verb') : t('Verb')}</span>
        <strong lang="nl">{verb.auxiliary}</strong>
        {word.is_reflexive && <span className="rounded-sm bg-black/5 px-2 font-medium">zich</span>}
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {forms.map(([label, form]) => <div key={label}>
          <dt className="text-sm text-[var(--ink-muted)]">{localizeLabel(label)}</dt>
          <dd className="font-semibold" lang="nl">{form}</dd>
        </div>)}
      </dl>
    </div>
  }
  if (!nounRow && !verbRow) return null
  return <section className="frost frost-strong flex flex-col gap-3 rounded-md p-4">{nounRow}{verbRow}</section>
}

export function Senses({ senses }: { senses: WordSense[] }) {
  const { language } = usePreferences()
  return (
    <ul className="space-y-3">
      {senses.map((sense, i) => <li key={i}>
        <p>
          <span className="mr-2 text-sm text-[var(--ink-muted)]">
            {localizeLabel(sense.pos)} {sense.article} {sense.is_reflexive && 'zich'}
          </span>
          <strong>{pickText(language, sense.en, sense.zh)}</strong>
        </p>
        <p lang="nl" className="text-[var(--ink-muted)]">{sense.nl}</p>
      </li>)}
    </ul>
  )
}

const labels = ['Collocations', 'Derivatives', 'Roots', 'Synonyms']

function InfoCard({ word }: { word: Word }) {
  const t = useT()
  const id = useId()
  const [tab, setTab] = useState(0)
  const { language } = usePreferences()
  const morphology = word.morphology
  const rows = [
    word.collocations?.map(({ phrase, en, zh }) => <p key={phrase}><strong lang="nl">{phrase}</strong> {pickText(language, en, zh)}</p>),
    word.derivatives?.map(({ word, pos, en, zh }) => <p key={word}><strong lang="nl">{word}</strong> {localizeLabel(pos)} {pickText(language, en, zh)}</p>),
    morphology && [
      ...(morphology?.parts?.map(({ piece, type, meaning, meaning_zh }, i) =>
        <p key={i}><strong lang="nl">{piece}</strong> {localizeLabel(type)} {pickText(language, meaning, meaning_zh)}</p>) ?? []),
      ...(morphology.summary ? [<p key="summary">{pickText(language, morphology.summary, morphology.summary_zh)}</p>] : []),
    ],
    word.synonyms?.map(({ word, pos, en, zh, nuance, nuance_zh }) => <div key={word}>
      <p><strong lang="nl">{word}</strong> {localizeLabel(pos)} {pickText(language, en, zh)}</p>
      <p className="text-[var(--ink-muted)]">{pickText(language, nuance, nuance_zh)}</p>
    </div>),
  ][tab]
  return (
    <section className="frost frost-strong rounded-md">
      <div role="tabpanel" id={id} aria-labelledby={id + tab} tabIndex={0} className="space-y-2 p-4 text-[var(--ink-muted)] [&_strong]:font-semibold [&_strong]:text-[var(--ink)]">
        {rows?.length ? <div className="space-y-2">{rows}</div> : t('No entries')}
      </div>
      <div role="tablist" aria-label={t('Word notes')} className="grid grid-cols-4 border-t border-black/10 p-1">
        {labels.map((label, i) => <button key={label} role="tab" id={id + i} aria-controls={id}
          aria-selected={tab === i} tabIndex={tab === i ? 0 : -1} onClick={() => setTab(i)}
          onKeyDown={event => {
            const next = new Map([['ArrowLeft', (i + 3) % 4], ['ArrowRight', (i + 1) % 4], ['Home', 0], ['End', 3]]).get(event.key)
            if (next === undefined) return
            event.preventDefault()
            setTab(next)
            document.getElementById(id + next)?.focus()
          }}
          className="rounded-sm text-sm text-[var(--ink-muted)] transition-colors aria-selected:bg-white aria-selected:font-semibold aria-selected:text-[var(--ink)]">{localizeLabel(label)}</button>)}
      </div>
    </section>
  )
}

function WordExampleRow({ wordId, example, onLookup }: {
  wordId: number
  example: WordExample
  onLookup: Lookup
}) {
  const t = useT()
  const isDemo = useIsDemo()
  const savedId = useSavedSentenceId(example.nl)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function toggleBookmark() {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await toggleSavedSentence({
        word_id: wordId,
        nl: example.nl,
        en: example.en, zh: example.zh,
        audio_url: example.audio_url || undefined,
        source_type: 'word_example',
        target_forms: example.target_forms?.length ? example.target_forms : undefined,
      })
    } catch (reason) {
      setError(writeError(reason, t('Could not save. Try again.')))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="py-3">
      <ExampleSentence example={example} onLookup={onLookup} trailing={!isDemo && (
        <button type="button"
          aria-label={savedId ? t('Remove saved sentence') : t('Save sentence')}
          aria-pressed={!!savedId}
          disabled={saving}
          onClick={() => void toggleBookmark()}
          className={'grid min-h-[44px] min-w-[44px] place-items-center disabled:opacity-50 ' +
            (savedId ? 'text-[var(--accent-noun)] [&_svg]:fill-[var(--accent-noun)]' : 'text-[var(--ink-muted)]')}>
          <Icon name="bookmark" size={18} />
        </button>
      )} />
      <p className="text-[var(--ink-muted)]">{gloss(example)}</p>
      {error && <p role="alert" className="mt-1 text-sm text-[var(--accent-danger)]">{error}</p>}
    </div>
  )
}

function WordNoteCard({ wordId }: { wordId: number }) {
  const t = useT()
  const isDemo = useIsDemo()
  const savedNote = useWordNote(wordId)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  if (isDemo && !savedNote) return null

  function openEditor() {
    setDraft(savedNote)
    setError('')
    setEditing(true)
  }

  async function submit(nextNote: string) {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await saveNote(wordId, nextNote)
      setEditing(false)
    } catch (reason) {
      setError(writeError(reason, t('Could not save. Try again.')))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="frost frost-strong rounded-md p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
          <Icon name="note" size={16} />
          {t('Note')}
        </span>
        {!isDemo && !editing && (
          <button type="button" onClick={openEditor}
            className="inline-flex min-h-[44px] items-center px-2 text-sm font-semibold text-[var(--accent-terracotta)]">
            {savedNote ? t('Edit') : t('Add note')}
          </button>
        )}
      </div>
      {error && <p role="alert" className="mt-1 text-sm text-[var(--accent-danger)]">{error}</p>}
      {!isDemo && editing ? (
        <div className="mt-2 flex flex-col gap-2">
          <textarea aria-label={t('Word note')} rows={3} maxLength={500} value={draft} disabled={saving}
            placeholder={t('Personal note')}
            onChange={event => setDraft(event.target.value)}
            className="w-full rounded-sm border border-[var(--border-subtle)] bg-white/75 p-2.5 text-sm text-[var(--ink)] placeholder:text-[var(--ink-soft)] focus:border-[var(--accent-noun)] focus:outline-none disabled:opacity-50" />
          <div className="flex items-center gap-2">
            <button type="button" disabled={saving} onClick={() => void submit(draft)}
              className="min-h-[44px] rounded-md bg-[var(--action-primary)] px-4 text-sm font-semibold text-white disabled:opacity-50">
              {t('Save')}
            </button>
            <button type="button" disabled={saving} onClick={() => { setError(''); setEditing(false) }}
              className="min-h-[44px] px-3 text-sm font-medium text-[var(--ink-muted)] disabled:opacity-50">
              {t('Cancel')}
            </button>
            {savedNote && (
              <button type="button" disabled={saving} onClick={() => void submit('')}
                className="ml-auto min-h-[44px] px-2 text-sm font-medium text-[var(--ink-muted)] underline disabled:opacity-50">
                {t('Clear')}
              </button>
            )}
          </div>
        </div>
      ) : (
        savedNote && <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--ink)]">{savedNote}</p>
      )}
    </section>
  )
}

function WordCorpusPanel({ wordId, hasStaticExamples, onLookup }: {
  wordId: number
  hasStaticExamples: boolean
  onLookup: Lookup
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const feed = useCorpusFeed(open, (register, offset) => getWordExamples(wordId, { register, limit: 6, offset }), wordId)
  const closedLabel = hasStaticExamples ? t('More examples') : t('Examples')

  return (
    <div className={hasStaticExamples ? 'py-2' : 'py-1'}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
        className="flex min-h-[44px] w-full items-center justify-between text-sm font-semibold text-[var(--accent-terracotta)]">
        <span>{open ? t('Hide examples') : closedLabel}</span>
      </button>
      {open && (
        <div className="pb-2 pt-1">
          <CorpusExamples {...feed} onRegisterChange={feed.setRegister} onRetry={feed.retry}
            onLoadMore={feed.loadMore} onLookup={onLookup} wordId={wordId} />
        </div>
      )}
    </div>
  )
}

export function WordDetail({ word, lit, onLookup, onAddToDeck }: HeadProps & { onLookup: Lookup }) {
  const t = useT()
  const inRouter = useInRouterContext()
  return (
    <div className={scrollArea}>
      <WordHead word={word} lit={lit} detail showArticle onAddToDeck={onAddToDeck} />
      {inRouter && word.id > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-2">
          {word.conjugations && (
            <Link to={`/practice/verbs?word_id=${word.id}&from=library`} state={{ verbWord: word }}
              onClick={audioPlayer.unlock}
              className="frost frost-strong inline-flex min-h-[44px] items-center gap-1.5 rounded-pill px-3.5 text-sm font-medium text-[var(--ink)]">
              <Icon name="verb" size={16} /> {t('Drill forms')}
            </Link>
          )}
          <Link to={`/practice/cloze?word_id=${word.id}&from=library`} onClick={audioPlayer.unlock}
            className="frost frost-strong inline-flex min-h-[44px] items-center gap-1.5 rounded-pill px-3.5 text-sm font-medium text-[var(--ink)]">
            <Icon name="quote" size={16} /> {t('Cloze')}
          </Link>
        </div>
      )}
      <Grammar word={word} />
      <section className="frost frost-strong rounded-md p-4"><Senses senses={word.senses} /></section>
      <section className="frost frost-strong divide-y divide-black/10 rounded-md px-4">
        {word.examples.map(example => <WordExampleRow key={example.id} wordId={word.id} example={example} onLookup={onLookup} />)}
        <WordCorpusPanel wordId={word.id} hasStaticExamples={word.examples.length > 0} onLookup={onLookup} />
      </section>
      <InfoCard word={word} />
      <WordNoteCard wordId={word.id} />
    </div>
  )
}
