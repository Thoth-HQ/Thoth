import { getSpellingPractice } from '../api/client'
import { AudioStatus } from '../components/AudioStatus'
import { DrillSession, missedWord, type DrillCardProps } from '../components/DrillSession'
import { DrillTypingForm } from '../components/DrillTyping'
import { Icon } from '../components/Icons'
import { ArticlePill } from '../components/WordDetail'
import { buildSpellingAttempt, reportPracticeAttempt } from '../session/practice'
import { checkSpelling, sampleLocalSpelling } from '../session/spelling'
import type { SpellingPracticeItem } from '../types/api'

export function SpellingPage({ userId }: { userId: number }) {
  return (
    <DrillSession<SpellingPracticeItem>
      userId={userId}
      exerciseType="typing"
      title="Spelling"
      emptyTitle="No spelling cards yet"
      missedHeading="Missed words"
      sampleLocal={id => sampleLocalSpelling(id, 15)}
      fetchRemote={() => getSpellingPractice(15).then(r => r.items)}
      getWordId={item => item.word_id}
      getLemma={item => item.lemma}
      getAudioUrl={item => item.audio_word_url}
      renderMissedContent={missedWord}
      onAttempt={({ item, ...attempt }) => reportPracticeAttempt(buildSpellingAttempt(item, attempt))}
      Card={SpellingCard}
    />
  )
}

function SpellingCard(session: DrillCardProps<SpellingPracticeItem>) {
  const { item, syllableBreaks, replay } = session
  const headword = syllableBreaks && item.syllables ? item.syllables : item.lemma

  return (
    <DrillTypingForm
      session={session}
      word={item}
      target={item.lemma}
      inputLabel="Spell the Dutch word"
      placeholder="Type Dutch word"
      expectedLabel="Spelling"
      errorCode="wrong_spelling"
      check={checkSpelling}
      gloss={item.en}
      heading={
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 lang="nl" className="min-w-0 text-3xl font-bold wrap-anywhere sm:text-4xl">{headword}</h1>
          {item.article && <ArticlePill article={item.article} />}
        </div>
      }
    >
      <div className="flex flex-col items-center gap-1.5">
        <button type="button" aria-label="Play audio" onClick={replay}
          className="frost frost-strong inline-flex min-h-[56px] items-center gap-2 rounded-pill px-6 text-base font-semibold text-[var(--ink)]">
          <Icon name="sound" size={20} /> Listen
        </button>
        <AudioStatus url={item.audio_word_url} />
      </div>
      {item.pos && <p className="mt-4 text-sm font-medium text-[var(--ink-muted)]">{item.pos}</p>}
      <p lang="en" className={(item.pos ? 'mt-1 ' : 'mt-4 ') + 'text-xl font-semibold wrap-anywhere'}>{item.en}</p>
    </DrillTypingForm>
  )
}
