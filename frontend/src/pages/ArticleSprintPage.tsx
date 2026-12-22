import { getArticlePractice } from '../api/client'
import { DrillAudioButton, DrillPanel, DrillSession, missedWord, type DrillCardProps } from '../components/DrillSession'
import { useShortcuts } from '../components/StudySession'
import { ArticlePill } from '../components/WordDetail'
import { getArticleHint, sampleLocalArticleSprint } from '../session/articleRules'
import { buildArticleAttempt, reportPracticeAttempt } from '../session/practice'
import type { ArticlePracticeItem } from '../types/api'

export function ArticleSprintPage({ userId }: { userId: number }) {
  return (
    <DrillSession<ArticlePracticeItem>
      userId={userId}
      exerciseType="choice"
      title="de/het Sprint"
      countdownMs={30_000}
      continueLabel="Continue"
      saveErrorText="Could not save sprint."
      emptyTitle="No noun cards yet"
      missedHeading="Missed words"
      sampleLocal={id => sampleLocalArticleSprint(id, 30)}
      fetchRemote={() => getArticlePractice(30).then(r => r.items)}
      getWordId={item => item.word_id}
      getLemma={item => item.lemma}
      getAudioUrl={item => item.audio_word_url}
      renderMissedContent={missedWord}
      onAttempt={({ item, ...attempt }) => reportPracticeAttempt(buildArticleAttempt(item, attempt))}
      Card={ArticleCard}
    />
  )
}

function ArticleCard({ item, inFeedback, answer, replay, syllableBreaks }: DrillCardProps<ArticlePracticeItem>) {
  const headword = syllableBreaks && item.syllables ? item.syllables : item.lemma
  const hint = inFeedback ? getArticleHint(item.lemma, item.article) : null

  function pick(choice: 'de' | 'het') {
    const correct = choice === item.article
    answer({
      correct, hintUsed: false, revealed: false,
      errorCode: correct ? undefined : 'wrong_article',
    }, correct ? 'advance' : 'feedback')
  }

  useShortcuts(inFeedback, {
    d: () => pick('de'), '1': () => pick('de'),
    h: () => pick('het'), '2': () => pick('het'), r: replay,
  })

  return (
    <DrillPanel actions={!inFeedback && (
      <div className="grid grid-cols-2 gap-3">
        <button type="button" onClick={() => pick('de')}
          className="frost frost-strong flex min-h-16 items-center justify-center rounded-md bg-[var(--surface-de)] text-xl font-bold text-[var(--accent-noun)]">
          de
        </button>
        <button type="button" onClick={() => pick('het')}
          className="frost frost-strong flex min-h-16 items-center justify-center rounded-md bg-[var(--surface-het)] text-xl font-bold text-[var(--accent-amber)]">
          het
        </button>
      </div>
    )}>
      <div className="frost frost-strong rounded-lg p-6 text-center">
        <h1 lang="nl" className="text-3xl font-bold wrap-anywhere sm:text-4xl">{headword}</h1>
        <p lang="en" className="mt-2 text-lg text-[var(--ink-muted)] wrap-anywhere">{item.en}</p>
        {item.audio_word_url && (
          <div className="mt-4 flex flex-col items-center gap-1">
            <DrillAudioButton url={item.audio_word_url} lemma={item.lemma} replay={replay} />
          </div>
        )}
      </div>
      {inFeedback && (
        <div className="frost frost-strong rounded-md p-4">
          <div className="flex items-center gap-2">
            <ArticlePill article={item.article} />
            <strong lang="nl" className="text-base font-semibold wrap-anywhere">{item.lemma}</strong>
          </div>
          <p className="mt-1.5 text-sm font-semibold text-[var(--accent-terracotta)]">Wrong article</p>
          {hint && <p className="mt-1 text-sm text-[var(--ink-muted)]">{hint}</p>}
        </div>
      )}
    </DrillPanel>
  )
}
