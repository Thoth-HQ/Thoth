import { Link, useSearchParams } from 'react-router-dom'
import { getClozePractice } from '../api/client'
import { DrillClozeCard } from '../components/DrillCloze'
import { DrillSession } from '../components/DrillSession'
import { buildClozeAttempt, reportPracticeAttempt } from '../session/practice'
import type { ClozeItem, ClozeQueryOptions, ClozeSource } from '../types/api'

function positiveInt(raw: string | null): number | undefined {
  if (!raw) return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function parseSource(raw: string | null): ClozeSource {
  return raw === 'sentences' || raw === 'captures' ? raw : 'all'
}

function backTarget(from: string | null): [string, string] {
  switch (from) {
    case 'library-sentences': return ['/library?view=sentences', 'Back to Sentences']
    case 'library-captures': return ['/library?view=captures', 'Back to Captures']
    case 'library': return ['/library', 'Back to Library']
    default: return ['/practice', 'Back to Practice']
  }
}

export function ClozePage({ userId }: { userId: number }) {
  const [params] = useSearchParams()
  const source = parseSource(params.get('source'))
  const sentenceId = positiveInt(params.get('sentence_id'))
  const captureId = positiveInt(params.get('capture_id'))
  const wordId = positiveInt(params.get('word_id'))
  const [backTo, backLabel] = backTarget(params.get('from'))

  const query: ClozeQueryOptions = {
    source,
    limit: 10,
    sentence_id: sentenceId,
    capture_id: captureId,
    word_id: wordId,
  }

  return (
    <DrillSession<ClozeItem>
      key={params.toString()}
      userId={userId}
      exerciseType="cloze"
      title="Sentence Cloze"
      emptyTitle="No cloze sentences yet"
      missedHeading="Missed sentences"
      backTo={backTo}
      backLabel={backLabel}
      skipSprintFinish
      emptyAction={
        <Link to="/library?view=sentences" className="frost frost-strong flex min-h-[44px] items-center rounded-md px-5 text-sm font-semibold">
          Saved sentences
        </Link>
      }
      sampleLocal={() => null}
      fetchRemote={() => getClozePractice(query).then(r => r.items)}
      getItemKey={item => `${item.source_type}:${item.source_id}:${item.target_key}:${item.prompt_hash}`}
      getWordId={item => item.word_id}
      getLemma={item => item.lemma}
      getAudioUrl={item => item.audio_url}
      renderMissedContent={item => (
        <>
          <p lang="nl" className="text-sm font-semibold text-[var(--ink)]">{item.nl}</p>
          {item.en && <p lang="en" className="mt-0.5 text-sm text-[var(--ink-muted)]">{item.en}</p>}
        </>
      )}
      onAttempt={({ item, ...attempt }) => reportPracticeAttempt(buildClozeAttempt(item, attempt))}
      Card={DrillClozeCard}
    />
  )
}
