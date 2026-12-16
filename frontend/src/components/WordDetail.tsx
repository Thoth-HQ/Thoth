import { useId, useState } from 'react'
import { audioPlayer } from '../audio/player'
import { usePreferences } from '../session/preferences'
import type { Word, WordSense } from '../types/api'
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
  const { syllableBreaks } = usePreferences()
  const url = word.audio_word_url
  const headword = syllableBreaks && word.syllables ? word.syllables : word.lemma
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

export function WordDetail({ word, lit, onLookup, onAddToDeck }: HeadProps & { onLookup: Lookup }) {
  return (
    <div className={scrollArea}>
      <WordHead word={word} lit={lit} detail showArticle onAddToDeck={onAddToDeck} />
      <Grammar word={word} />
      <section className="frost frost-strong rounded-md p-4"><Senses senses={word.senses} /></section>
      {!!word.examples.length && <section className="frost frost-strong divide-y divide-black/10 rounded-md px-4">
        {word.examples.map(example => <div key={example.id} className="py-3">
          <ExampleSentence example={example} onLookup={onLookup} />
          <p lang="en" className="text-[var(--ink-muted)]">{example.en}</p>
        </div>)}
      </section>}
      <InfoCard word={word} />
    </div>
  )
}
