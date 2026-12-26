import { useT, localizeLabel, gloss } from '../i18n/messages'
import { useMemo, useState } from 'react'
import { audioPlayer } from '../audio/player'
import {
  checkTokenOrder, deterministicShuffleTokens, formatGrammarSentence, longestValidPrefixLength,
  type GrammarTokenOrderItem,
} from '../session/grammar'
import { formatErrorDiagnostic } from '../session/practice'
import { DrillAudioButton, DrillPanel, type DrillCardProps } from './DrillSession'
import { Icon } from './Icons'
import { primary } from './StudySession'

interface TokenOrderFormProps {
  item: GrammarTokenOrderItem
  onSubmit: (correct: boolean) => void
}

type TokenOrderResult = {
  correct: boolean
  revealed: boolean
  errorCode?: string
  submittedTokens: string[]
}

export function DrillTokenOrderForm({ item, onSubmit }: TokenOrderFormProps) {
  const t = useT()
  const bankOrder = useMemo(
    () => deterministicShuffleTokens(item.tokens, item.id),
    [item.id, item.tokens],
  )
  const [selectedIndices, setSelectedIndices] = useState<number[]>([])
  const [result, setResult] = useState<TokenOrderResult | null>(null)

  const placedSet = useMemo(() => new Set(selectedIndices), [selectedIndices])
  const allPlaced = selectedIndices.length === item.tokens.length

  function addToken(tokenIndex: number) {
    if (result || placedSet.has(tokenIndex)) return
    setSelectedIndices(prev => [...prev, tokenIndex])
  }

  function removeToken(position: number) {
    if (result) return
    setSelectedIndices(prev => prev.filter((_, i) => i !== position))
  }

  function applyHint() {
    if (result || allPlaced) return
    const selectedTokens = selectedIndices.map(i => item.tokens[i])
    const { target, prefixLength } = longestValidPrefixLength(selectedTokens, item)
    const nextPrefix = selectedIndices.slice(0, prefixLength)
    const used = new Set(nextPrefix)
    const neededToken = target[prefixLength]
    const nextIndex = bankOrder.find(i => !used.has(i) && item.tokens[i] === neededToken)
    if (nextIndex === undefined) return
    setSelectedIndices([...nextPrefix, nextIndex])
  }

  function submit(revealed: boolean) {
    if (result || (!revealed && !allPlaced)) return
    const submittedTokens = revealed ? [] : selectedIndices.map(i => item.tokens[i])
    const checked = revealed ? { correct: false, errorCode: item.error_code } : checkTokenOrder(submittedTokens, item)
    setResult({ ...checked, revealed, submittedTokens })
    onSubmit(checked.correct)
  }

  if (result) {
    const diagnostic = !result.correct && !result.revealed ? formatErrorDiagnostic(result.errorCode) : null
    const expectedSentence = formatGrammarSentence(item.starts_with, item.tokens, item.punctuation)
    const submittedSentence = !result.correct && !result.revealed
      ? formatGrammarSentence(item.starts_with, result.submittedTokens, item.punctuation)
      : null
    return (
      <DrillPanel>
        <div className="frost frost-strong flex flex-col gap-4 rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className={'text-sm font-semibold ' +
              (result.correct ? 'text-[var(--accent-teal-ink)]' : 'text-[var(--accent-danger)]')}>
              {result.correct ? t('Correct') : t('Missed')}
            </span>
          </div>
          {diagnostic && (
            <p className="text-sm font-semibold text-[var(--accent-terracotta)]">{diagnostic}</p>
          )}
          <p lang="nl" className="text-xl leading-relaxed font-semibold text-[var(--ink)] wrap-anywhere">
            {expectedSentence}
          </p>
          {submittedSentence && (
            <p lang="nl" className="border-t border-black/10 pt-3 text-base font-medium text-[var(--accent-danger)] line-through wrap-anywhere">
              {submittedSentence}
            </p>
          )}
          <p className="text-sm text-[var(--ink-muted)] wrap-anywhere">{localizeLabel(item.rule_hint)}</p>
          <p className="text-sm text-[var(--ink-soft)] wrap-anywhere">{gloss(item)}</p>
          <div className="flex flex-wrap items-center gap-3">
            <DrillAudioButton url={null} text={expectedSentence} lemma={localizeLabel(item.rule_label)}
              replay={() => void audioPlayer.play(null, { text: expectedSentence })} />
          </div>
        </div>
      </DrillPanel>
    )
  }

  return (
    <DrillPanel actions={
      <button type="button" disabled={!allPlaced} onClick={() => submit(false)} className={primary + ' w-full'}>
        {t('Check')}
      </button>
    }>
      <div className="frost frost-strong flex flex-col gap-4 rounded-lg p-5 sm:p-6">
        <p className="text-center text-lg font-medium text-[var(--ink)] wrap-anywhere">{gloss(item)}</p>
        <div role="group" aria-label={t('Sentence order')}
          className="flex min-h-[68px] flex-wrap items-center gap-2 rounded-md border border-black/10 bg-white/70 p-3">
          {item.starts_with && (
            <span lang="nl"
              className="inline-flex min-h-[44px] items-center rounded-sm bg-[var(--surface-de)] px-3 text-base font-semibold text-[var(--accent-noun)]">
              {item.starts_with}
            </span>
          )}
          {selectedIndices.map((tokenIndex, position) => {
            const token = item.tokens[tokenIndex]
            return (
              <button key={`${tokenIndex}-${position}`} type="button" lang="nl"
                aria-label={t('Remove {0}', token)} onClick={() => removeToken(position)}
                className="inline-flex min-h-[44px] items-center rounded-sm border border-black/15 bg-white px-3 text-base font-semibold text-[var(--ink)]">
                {token}
              </button>
            )
          })}
          {allPlaced && item.punctuation && (
            <span className="text-lg font-semibold text-[var(--ink)]">{item.punctuation}</span>
          )}
        </div>
        <div role="group" aria-label={t('Available words')} className="flex flex-wrap items-center justify-center gap-2">
          {bankOrder.map(tokenIndex => {
            const token = item.tokens[tokenIndex]
            const placed = placedSet.has(tokenIndex)
            return (
              <button key={tokenIndex} type="button" lang="nl" disabled={placed}
                onClick={() => addToken(tokenIndex)}
                className={'inline-flex min-h-[44px] items-center rounded-sm border border-black/15 bg-white px-3.5 text-base font-medium text-[var(--ink)] transition-opacity ' +
                  (placed ? 'opacity-30' : '')}>
                {token}
              </button>
            )
          })}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-1">
          <button type="button" disabled={allPlaced} onClick={applyHint}
            className="inline-flex min-h-[44px] items-center gap-1.5 px-2 text-sm font-medium text-[var(--ink-muted)] disabled:opacity-40">
            <Icon name="bulb" size={16} /> {t('Hint')}
          </button>
          {selectedIndices.length > 0 && (
            <button type="button" onClick={() => setSelectedIndices([])}
              className="inline-flex min-h-[44px] items-center px-2 text-sm font-medium text-[var(--ink-muted)]">
              {t('Clear')}
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => submit(true)}
            className="inline-flex min-h-[44px] items-center px-2 text-sm font-medium text-[var(--ink-muted)]">
            {t('Show answer')}
          </button>
        </div>
      </div>
    </DrillPanel>
  )
}

export function DrillTokenOrderCard(session: DrillCardProps<GrammarTokenOrderItem>) {
  return <DrillTokenOrderForm item={session.item} onSubmit={session.answer} />
}
