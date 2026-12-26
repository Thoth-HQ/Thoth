import { DrillSession } from '../components/DrillSession'
import { DrillTokenOrderCard } from '../components/DrillTokenOrder'
import { formatGrammarSentence, getGrammarPack, type GrammarPackId, type GrammarTokenOrderItem } from '../session/grammar'

function GrammarPracticeSession({ userId, packId }: { userId: number; packId: GrammarPackId }) {
  const pack = getGrammarPack(packId)
  return (
    <DrillSession<GrammarTokenOrderItem>
      key={pack.id}
      userId={userId}
      title={pack.title}
      emptyTitle="No grammar prompts yet"
      missedHeading="Missed sentences"
      sampleLocal={() => pack.items}
      fetchRemote={async () => pack.items}
      getWordId={() => null}
      getItemKey={item => item.id}
      getLemma={item => item.rule_label}
      getAudioUrl={() => null}
      getAudioText={() => null}
      getMissedAudioText={item => formatGrammarSentence(item.starts_with, item.tokens, item.punctuation)}
      renderMissedContent={item => (
        <>
          <p lang="nl" className="text-sm font-semibold text-[var(--ink)]">
            {formatGrammarSentence(item.starts_with, item.tokens, item.punctuation)}
          </p>
          <p lang="en" className="mt-0.5 text-sm text-[var(--ink-muted)]">{item.en}</p>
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
