import { useT, localizeLabel, gloss } from '../i18n/messages'
import { DrillSession } from '../components/DrillSession'
import { DrillTokenOrderCard } from '../components/DrillTokenOrder'
import { formatGrammarSentence, getGrammarPack, type GrammarPackId, type GrammarTokenOrderItem } from '../session/grammar'

function GrammarPracticeSession({ userId, packId }: { userId: number; packId: GrammarPackId }) {
  const t = useT()
  const pack = getGrammarPack(packId)
  return (
    <DrillSession<GrammarTokenOrderItem>
      key={pack.id}
      userId={userId}
      title={localizeLabel(pack.title)}
      emptyTitle={t('No grammar prompts yet')}
      missedHeading={t('Missed sentences')}
      sampleLocal={() => pack.items}
      fetchRemote={async () => pack.items}
      getWordId={() => null}
      getItemKey={item => item.id}
      getLemma={item => localizeLabel(item.rule_label)}
      getAudioUrl={() => null}
      getAudioText={() => null}
      getMissedAudioText={item => formatGrammarSentence(item.starts_with, item.tokens, item.punctuation)}
      renderMissedContent={item => (
        <>
          <p lang="nl" className="text-sm font-semibold text-[var(--ink)]">
            {formatGrammarSentence(item.starts_with, item.tokens, item.punctuation)}
          </p>
          <p className="mt-0.5 text-sm text-[var(--ink-muted)]">{gloss(item)}</p>
        </>
      )}
      Card={DrillTokenOrderCard}
    />
  )
}

export function WordOrderPracticePage({ userId }: { userId: number }) {
  return <GrammarPracticeSession userId={userId} packId="v2" />
}

export function SeparableVerbsPracticePage({ userId }: { userId: number }) {
  return <GrammarPracticeSession userId={userId} packId="separable" />
}
