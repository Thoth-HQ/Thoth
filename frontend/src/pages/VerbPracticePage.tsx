import { useLocation, useSearchParams } from 'react-router-dom'
import { getVerbPractice } from '../api/client'
import { DrillAudioButton, DrillSession, type DrillCardProps } from '../components/DrillSession'
import { DrillTypingForm } from '../components/DrillTyping'
import { getAllCachedWords } from '../session/packStore'
import { buildVerbAttempt, classifyVerbError, reportPracticeAttempt } from '../session/practice'
import {
  buildVerbCard, buildVerbSession, checkVerbAnswer, primaryVerbTarget, sampleLocalVerbPractice,
  type VerbDrillCard, type VerbTense,
} from '../session/verbDrill'
import type { LexicalWord, VerbPracticeItem } from '../types/api'

const allTenses: VerbTense[] = ['present_sg', 'past_sg', 'past_pl', 'past_participle']

function toVerbPracticeItem(word: LexicalWord): VerbPracticeItem | null {
  const c = word.conjugations
  if (!c?.present_sg?.trim() || !c.past_sg?.trim() || !c.past_pl?.trim() || !c.past_participle?.trim()) return null
  return {
    word_id: word.id,
    lemma: word.lemma,
    syllables: word.syllables,
    is_reflexive: word.is_reflexive,
    en: word.senses.find(s => s.pos === 'verb' && s.en)?.en ?? word.senses[0]?.en ?? '',
    audio_word_url: word.audio_word_url,
    conjugations: c,
  }
}

export function VerbPracticePage({ userId }: { userId: number }) {
  const [params] = useSearchParams()
  const location = useLocation()
  const rawWordId = Number(params.get('word_id'))
  const focusedWordId = Number.isSafeInteger(rawWordId) && rawWordId > 0 ? rawWordId : null
  const fromLibrary = params.get('from') === 'library'
  const stateVerb = (location.state as { verbWord?: LexicalWord } | null)?.verbWord

  function sampleLocal(id: number): VerbDrillCard[] | null {
    if (focusedWordId !== null) {
      const candidate = stateVerb?.id === focusedWordId
        ? toVerbPracticeItem(stateVerb)
        : (() => {
            const match = getAllCachedWords(id, 0).find(({ word }) => word.id === focusedWordId)?.word
            return match ? toVerbPracticeItem(match) : null
          })()
      if (candidate) return allTenses.map(tense => buildVerbCard(candidate, tense))
    }
    const items = sampleLocalVerbPractice(id, 15)
    return items ? buildVerbSession(items) : null
  }

  return (
    <DrillSession<VerbDrillCard>
      key={focusedWordId ?? 'all'}
      userId={userId}
      exerciseType="typing"
      title="Verbs"
      emptyTitle="No verb cards yet"
      missedHeading="Missed verbs"
      backTo={fromLibrary ? '/library' : '/practice'}
      backLabel={fromLibrary ? 'Back to Library' : 'Back to Practice'}
      getItemKey={card => `${card.item.word_id}:${card.tense}`}
      sampleLocal={sampleLocal}
      fetchRemote={() => getVerbPractice(15).then(r => buildVerbSession(r.items))}
      getWordId={card => card.item.word_id}
      getLemma={card => card.item.lemma}
      getAudioUrl={card => card.item.audio_word_url}
      renderMissedContent={missedVerb}
      onAttempt={({ item, ...attempt }) => reportPracticeAttempt(buildVerbAttempt(item, attempt))}
      Card={VerbCard}
    />
  )
}

function missedVerb({ item, label, expected }: VerbDrillCard) {
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-2">
        <span lang="nl" className="font-semibold">{item.lemma}</span>
        <span className="text-sm text-[var(--accent-terracotta)]">{label}</span>
        <span lang="nl" className="text-sm font-medium text-[var(--ink)]">{primaryVerbTarget(expected)}</span>
      </div>
      <p lang="en" className="mt-0.5 text-sm text-[var(--ink-muted)]">{item.en}</p>
    </>
  )
}

function VerbCard(session: DrillCardProps<VerbDrillCard>) {
  const { item: card, syllableBreaks, replay } = session
  const { item } = card
  const { conjugations } = item
  const headword = syllableBreaks && item.syllables ? item.syllables : item.lemma

  return (
    <DrillTypingForm
      session={session}
      word={item}
      target={primaryVerbTarget(card.expected)}
      inputLabel={'Conjugate ' + item.lemma}
      placeholder="Type verb form"
      expectedLabel="Form"
      errorCode="wrong_conjugation"
      classifyError={classifyVerbError}
      check={checkVerbAnswer}
      paradigm={correct => <VerbParadigm card={card} correct={correct} />}
      heading={
        <>
          <h1 lang="nl" className="text-2xl font-bold wrap-anywhere sm:text-3xl">{headword}</h1>
          <p className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-[var(--ink-muted)]">
            <span>{conjugations.is_separable ? 'Separable verb' : 'Verb'}</span>
            <strong lang="nl" className="font-semibold text-[var(--ink)]">{conjugations.auxiliary}</strong>
            {item.is_reflexive && <span className="rounded-sm bg-black/5 px-2 font-medium text-[var(--ink)]">zich</span>}
          </p>
        </>
      }
    >
      <div className="flex flex-wrap items-center justify-center gap-2">
        <h1 lang="nl" className="text-3xl font-bold wrap-anywhere sm:text-4xl">{item.lemma}</h1>
        {item.is_reflexive && (
          <span className="rounded-sm bg-black/5 px-2 py-0.5 text-sm font-medium text-[var(--ink-muted)]">zich</span>
        )}
      </div>
      <p lang="en" className="mt-2 text-base text-[var(--ink-muted)] wrap-anywhere">{item.en}</p>
      {item.audio_word_url && (
        <div className="mt-3 flex flex-col items-center gap-1">
          <DrillAudioButton url={item.audio_word_url} lemma={item.lemma} replay={replay} />
        </div>
      )}
      <div className="mt-4 border-t border-black/10 pt-4">
        <p className="text-sm font-semibold text-[var(--accent-terracotta)]">{card.label}</p>
        <p lang="nl" className="mt-1 text-xl font-semibold text-[var(--ink)]">
          {card.cue} <span className="text-[var(--ink-soft)]">___</span>
        </p>
      </div>
    </DrillTypingForm>
  )
}

const forms: Array<[VerbTense, string]> = [
  ['present_sg', 'Present'], ['past_sg', 'Past sg.'], ['past_pl', 'Past pl.'], ['past_participle', 'Participle'],
]

export function VerbParadigm({ card, correct }: { card: VerbDrillCard; correct: boolean }) {
  const highlight = correct ? ' bg-[var(--surface-teal-soft)]' : ' bg-[var(--surface-terracotta-soft)]'
  return (
    <dl className="grid grid-cols-2 gap-2.5 border-t border-black/10 pt-3">
      {forms.map(([tense, label]) => (
        <div key={tense} className={'rounded-sm px-2.5 py-1.5' + (tense === card.tense ? highlight : '')}>
          <dt className="text-sm text-[var(--ink-muted)]">{label}</dt>
          <dd lang="nl" className="font-semibold wrap-anywhere">{card.item.conjugations[tense]}</dd>
        </div>
      ))}
    </dl>
  )
}
