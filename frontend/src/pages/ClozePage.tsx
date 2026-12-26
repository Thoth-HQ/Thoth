import { useT, translate, gloss } from '../i18n/messages'
import { Link, useSearchParams } from 'react-router-dom'
import { getClozePractice } from '../api/client'
import { DrillClozeCard } from '../components/DrillCloze'
import { DrillSession } from '../components/DrillSession'
import type { ClozeItem, ClozeQueryOptions, ClozeSource } from '../types/api'

function positiveInt(raw: string | null): number | undefined {
  if (!raw) return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function parseSource(raw: string | null): ClozeSource {
  return raw === 'sentences' ? raw : 'all'
}

function backTarget(from: string | null): [string, string] {
  switch (from) {
    case 'library-sentences': return ['/library?view=sentences', translate('Back to Sentences')]
    case 'library': return ['/library', translate('Back to Library')]
    default: return ['/practice', translate('Back to Practice')]
  }
}

export function ClozePage({ userId }: { userId: number }) {
  const t = useT()
  const [params] = useSearchParams()
  const source = parseSource(params.get('source'))
  const sentenceId = positiveInt(params.get('sentence_id'))
  const wordId = positiveInt(params.get('word_id'))
  const [backTo, backLabel] = backTarget(params.get('from'))

  const query: ClozeQueryOptions = {
    source,
    limit: 10,
    sentence_id: sentenceId,
    word_id: wordId,
  }

  return (
    <DrillSession<ClozeItem>
      key={params.toString()}
      userId={userId}
      title={t('Sentence Cloze')}
      emptyTitle={t('No cloze sentences yet')}
      missedHeading={t('Missed sentences')}
      backTo={backTo}
      backLabel={backLabel}
      emptyAction={
        <Link to="/library?view=sentences" className="frost frost-strong flex min-h-[44px] items-center rounded-md px-5 text-sm font-semibold">
          {t('Saved sentences')}
        </Link>
      }
      sampleLocal={() => null}
      fetchRemote={() => getClozePractice(query).then(r => r.items)}
      getItemKey={item => `${item.source_type}:${item.source_id}:${item.target_key}:${item.prompt_hash}`}
      getWordId={item => item.word_id}
      getLemma={item => item.lemma}
      getAudioUrl={item => item.audio_url}
      getAudioText={() => null}
      getMissedAudioText={item => item.nl}
      renderMissedContent={item => (
        <>
          <p lang="nl" className="text-sm font-semibold text-[var(--ink)]">{item.nl}</p>
          {gloss(item) && <p className="mt-0.5 text-sm text-[var(--ink-muted)]">{gloss(item)}</p>}
        </>
      )}
      Card={DrillClozeCard}
    />
  )
}
