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

type HeadProps = { word: Word; lit?: Mastery; detail?: boolean; showArticle?: boolean; onAddToDeck?: () => void; onShowPhoto?: () => void }

export function WordHead({ word, lit, detail, showArticle, onAddToDeck, onShowPhoto }: HeadProps) {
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
        {url && <button aria-label={'Play ' + word.lemma} onClick={() => void audioPlayer.play(url)}
          className="frost frost-strong flex min-h-[44px] items-center gap-1.5 rounded-pill px-4 text-sm font-medium text-[var(--ink)]">
          <Icon name="sound" size={16} /> NL
        </button>}
        {detail && onAddToDeck && <button type="button" aria-label="Add to deck" onClick={onAddToDeck}
          className="frost frost-strong flex min-h-[44px] items-center gap-1.5 rounded-pill px-3.5 text-sm font-medium text-[var(--ink)]">
          <Icon name="plus" size={16} /> Deck
        </button>}
        {detail && onShowPhoto && <button type="button" aria-label="Photo context" onClick={onShowPhoto}
          className="frost frost-strong flex min-h-[44px] items-center gap-1.5 rounded-pill px-3.5 text-sm font-medium text-[var(--accent-terracotta)]">
          <Icon name="photo" size={16} /> Photo
        </button>}
        {word.ipa && <span className="text-sm text-[var(--ink-muted)]">{word.ipa}</span>}
        <AudioStatus url={url} />
      </div>
    </div>
  )
}

function Grammar({ word }: { word: Word }) {
  const verb = word.conjugations
  let nounRow, verbRow
  if (word.article || word.plural) {
    nounRow = <div className="flex items-center gap-3" lang="nl">
      {word.article && <ArticlePill article={word.article} />}
      {word.plural && <span>pl. {word.plural}</span>}
    </div>
  }
  if (verb) {
    const forms = [['Present', verb.present_sg], ['Past sg.', verb.past_sg],
      ['Past pl.', verb.past_pl], ['Participle', verb.past_participle]]
    verbRow = <div className={nounRow ? 'border-t border-black/10 pt-3' : undefined}>
      <p className="flex flex-wrap items-center gap-3">
        <span>{verb.is_separable ? 'Separable verb' : 'Verb'}</span>
        <strong lang="nl">{verb.auxiliary}</strong>
        {word.is_reflexive && <span className="rounded-sm bg-black/5 px-2 font-medium">zich</span>}
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {forms.map(([label, form]) => <div key={label}>
          <dt className="text-sm text-[var(--ink-muted)]">{label}</dt>
          <dd className="font-semibold" lang="nl">{form}</dd>
        </div>)}
      </dl>
    </div>
  }
  if (!nounRow && !verbRow) return null
  return <section className="frost frost-strong flex flex-col gap-3 rounded-md p-4">{nounRow}{verbRow}</section>
}

export function Senses({ senses }: { senses: WordSense[] }) {
  return (
    <ul className="space-y-3">
      {senses.map((sense, i) => <li key={i}>
        <p lang="en">
          <span className="mr-2 text-sm text-[var(--ink-muted)]">
            {sense.pos} {sense.article} {sense.is_reflexive && 'zich'}
          </span>
          <strong>{sense.en}</strong>
        </p>
        <p lang="nl" className="text-[var(--ink-muted)]">{sense.nl}</p>
      </li>)}
    </ul>
  )
}

const labels = ['Collocations', 'Derivatives', 'Roots', 'Synonyms']

function InfoCard({ word }: { word: Word }) {
  const id = useId()
  const [tab, setTab] = useState(0)
  const morphology = word.morphology
  const rows = [
    word.collocations?.map(({ phrase, en }) => <p key={phrase}><strong lang="nl">{phrase}</strong> {en}</p>),
    word.derivatives?.map(({ word, pos, en }) => <p key={word}><strong lang="nl">{word}</strong> {pos} {en}</p>),
    morphology && [
      ...(morphology?.parts?.map(({ piece, type, meaning }, i) =>
        <p key={i}><strong lang="nl">{piece}</strong> {type} {meaning}</p>) ?? []),
      ...(morphology.summary ? [<p key="summary">{morphology.summary}</p>] : []),
    ],
    word.synonyms?.map(({ word, pos, en, nuance }) => <div key={word}>
      <p><strong lang="nl">{word}</strong> {pos} {en}</p>
      <p className="text-[var(--ink-muted)]">{nuance}</p>
    </div>),
  ][tab]
  return (
    <section className="frost frost-strong rounded-md">
      <div role="tabpanel" id={id} aria-labelledby={id + tab} tabIndex={0} className="space-y-2 p-4 text-[var(--ink-muted)] [&_strong]:font-semibold [&_strong]:text-[var(--ink)]">
        {rows?.length ? <div lang="en" className="space-y-2">{rows}</div> : 'No entries'}
      </div>
      <div role="tablist" aria-label="Word notes" className="grid grid-cols-4 border-t border-black/10 p-1">
        {labels.map((label, i) => <button key={label} role="tab" id={id + i} aria-controls={id}
          aria-selected={tab === i} tabIndex={tab === i ? 0 : -1} onClick={() => setTab(i)}
          onKeyDown={event => {
            const next = new Map([['ArrowLeft', (i + 3) % 4], ['ArrowRight', (i + 1) % 4], ['Home', 0], ['End', 3]]).get(event.key)
            if (next === undefined) return
            event.preventDefault()
            setTab(next)
            document.getElementById(id + next)?.focus()
          }}
          className="rounded-sm text-sm text-[var(--ink-muted)] transition-colors aria-selected:bg-white aria-selected:font-semibold aria-selected:text-[var(--ink)]">{label}</button>)}
      </div>
    </section>
  )
}

function WordExampleRow({ wordId, example, onLookup }: {
  wordId: number
  example: WordExample
  onLookup: Lookup
}) {
  const savedId = useSavedSentenceId(example.nl)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  async function toggleBookmark() {
    if (saving) return
    setSaving(true)
    setError(false)
    try {
      await toggleSavedSentence({
        word_id: wordId,
        nl: example.nl,
        en: example.en,
        audio_url: example.audio_url || undefined,
        source_type: 'word_example',
        target_forms: example.target_forms?.length ? example.target_forms : undefined,
      })
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="py-3">
      <ExampleSentence example={example} onLookup={onLookup} trailing={(
        <button type="button"
          aria-label={savedId ? 'Remove saved sentence' : 'Save sentence'}
          aria-pressed={!!savedId}
          disabled={saving}
          onClick={() => void toggleBookmark()}
          className={'grid min-h-[44px] min-w-[44px] place-items-center disabled:opacity-50 ' +
            (savedId ? 'text-[var(--accent-noun)] [&_svg]:fill-[var(--accent-noun)]' : 'text-[var(--ink-muted)]')}>
          <Icon name="bookmark" size={18} />
        </button>
      )} />
      <p lang="en" className="text-[var(--ink-muted)]">{example.en}</p>
      {error && <p role="alert" className="mt-1 text-sm text-[var(--accent-danger)]">Could not save. Try again.</p>}
    </div>
  )
}

function WordNoteCard({ wordId }: { wordId: number }) {
  const savedNote = useWordNote(wordId)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  function openEditor() {
    setDraft(savedNote)
    setError(false)
    setEditing(true)
  }

  async function submit(nextNote: string) {
    if (saving) return
    setSaving(true)
    setError(false)
    try {
      await saveNote(wordId, nextNote)
      setEditing(false)
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="frost frost-strong rounded-md p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
          <Icon name="note" size={16} />
          Note
        </span>
        {!editing && (
          <button type="button" onClick={openEditor}
            className="inline-flex min-h-[44px] items-center px-2 text-sm font-semibold text-[var(--accent-terracotta)]">
            {savedNote ? 'Edit' : 'Add note'}
          </button>
        )}
      </div>
      {error && <p role="alert" className="mt-1 text-sm text-[var(--accent-danger)]">Could not save. Try again.</p>}
      {editing ? (
        <div className="mt-2 flex flex-col gap-2">
          <textarea aria-label="Word note" rows={3} maxLength={500} value={draft} disabled={saving}
            placeholder="Personal note"
            onChange={event => setDraft(event.target.value)}
            className="w-full rounded-sm border border-[var(--border-subtle)] bg-white/75 p-2.5 text-sm text-[var(--ink)] placeholder:text-[var(--ink-soft)] focus:border-[var(--accent-noun)] focus:outline-none disabled:opacity-50" />
          <div className="flex items-center gap-2">
            <button type="button" disabled={saving} onClick={() => void submit(draft)}
              className="min-h-[44px] rounded-md bg-[var(--action-primary)] px-4 text-sm font-semibold text-white disabled:opacity-50">
              Save
            </button>
            <button type="button" disabled={saving} onClick={() => { setError(false); setEditing(false) }}
              className="min-h-[44px] px-3 text-sm font-medium text-[var(--ink-muted)] disabled:opacity-50">
              Cancel
            </button>
            {savedNote && (
              <button type="button" disabled={saving} onClick={() => void submit('')}
                className="ml-auto min-h-[44px] px-2 text-sm font-medium text-[var(--ink-muted)] underline disabled:opacity-50">
                Clear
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
  const [open, setOpen] = useState(false)
  const feed = useCorpusFeed(open, (register, offset) => getWordExamples(wordId, { register, limit: 6, offset }), wordId)
  const closedLabel = hasStaticExamples ? 'More examples' : 'Examples'

  return (
    <div className={hasStaticExamples ? 'py-2' : 'py-1'}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
        className="flex min-h-[44px] w-full items-center justify-between text-sm font-semibold text-[var(--accent-terracotta)]">
        <span>{open ? 'Hide examples' : closedLabel}</span>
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

export function WordDetail({ word, lit, onLookup, onAddToDeck, onShowPhoto }: HeadProps & { onLookup: Lookup }) {
  const inRouter = useInRouterContext()
  return (
    <div className={scrollArea}>
      <WordHead word={word} lit={lit} detail showArticle onAddToDeck={onAddToDeck} onShowPhoto={onShowPhoto} />
      {inRouter && word.id > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-2">
          {word.conjugations && (
            <Link to={`/practice/verbs?word_id=${word.id}&from=library`} state={{ verbWord: word }}
              onClick={audioPlayer.unlock}
              className="frost frost-strong inline-flex min-h-[44px] items-center gap-1.5 rounded-pill px-3.5 text-sm font-medium text-[var(--ink)]">
              <Icon name="verb" size={16} /> Drill forms
            </Link>
          )}
          <Link to={`/practice/cloze?word_id=${word.id}&from=library`} onClick={audioPlayer.unlock}
            className="frost frost-strong inline-flex min-h-[44px] items-center gap-1.5 rounded-pill px-3.5 text-sm font-medium text-[var(--ink)]">
            <Icon name="quote" size={16} /> Cloze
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
