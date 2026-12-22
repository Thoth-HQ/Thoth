import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { checkClozeAnswers, sliceClozeSegments, type ClozeCheckResult } from '../session/cloze'
import { formatErrorDiagnostic } from '../session/practice'
import { buildSpellingHint, maxSpellingHints } from '../session/spelling'
import type { ClozeBlank, ClozeItem } from '../types/api'
import { DrillAudioButton, DrillPanel, type DrillCardProps } from './DrillSession'
import { Icon } from './Icons'
import { primary } from './StudySession'
import { ArticlePill } from './WordDetail'

interface ClozeFormProps {
  nl: string
  en?: string
  blanks: readonly ClozeBlank[]
  audioUrl: string | null
  lemma: string
  article?: string | null
  index: number
  replay: () => void
  starButton?: ReactNode
  starError?: ReactNode
  extraFeedback?: ReactNode
  secondaryAction?: ReactNode
  onSubmit: (result: { correct: boolean; hintUsed: boolean; revealed: boolean; errorCode?: string }) => void
}

function blankLabel(blank: ClozeBlank, index: number, total: number) {
  if (total === 1) return 'Fill in the blank'
  if (blank.kind === 'particle') return 'Verb particle'
  if (blank.kind === 'stem') return 'Verb stem'
  return `Blank ${index + 1}`
}

export function DrillClozeForm({
  nl, en, blanks, audioUrl, lemma, article, index, replay,
  starButton, starError, extraFeedback, secondaryAction, onSubmit,
}: ClozeFormProps) {
  const formId = useId()
  const inputRefs = useRef<(HTMLInputElement | null)[]>([])
  const [inputs, setInputs] = useState<string[]>(() => blanks.map(() => ''))
  const [activeBlank, setActiveBlank] = useState(0)
  const [hintLevels, setHintLevels] = useState<number[]>(() => blanks.map(() => 0))
  const [result, setResult] = useState<(ClozeCheckResult & { revealed: boolean }) | null>(null)
  const segments = useMemo(() => sliceClozeSegments(nl, blanks), [nl, blanks])

  useEffect(() => {
    if (!index) return
    const frame = window.requestAnimationFrame(() => inputRefs.current[0]?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [index])

  const allFilled = blanks.length > 0 && inputs.every(value => value.trim().length > 0)
  const anyHintLeft = blanks.some((blank, i) => (hintLevels[i] ?? 0) < maxSpellingHints(blank.answer))
  const hintUsed = hintLevels.some(level => level > 0)

  function revealHint() {
    const preferred = activeBlank < blanks.length && (hintLevels[activeBlank] ?? 0) < maxSpellingHints(blanks[activeBlank].answer)
      ? activeBlank
      : blanks.findIndex((blank, i) => (hintLevels[i] ?? 0) < maxSpellingHints(blank.answer))
    if (preferred < 0) return
    setHintLevels(prev => prev.map((level, i) => (i === preferred ? level + 1 : level)))
  }

  function submit(revealed: boolean) {
    if (result || (!revealed && !allFilled)) return
    const checked = checkClozeAnswers(revealed ? blanks.map(() => '') : inputs, blanks)
    const correct = !revealed && checked.correct
    const errorCode = correct ? undefined : (revealed ? 'wrong_cloze' : checked.errorCode)
    setResult({ ...checked, correct, revealed, errorCode })
    onSubmit({ correct, hintUsed, revealed, errorCode })
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>, blankIndex: number) {
    if (event.key !== 'Enter') return
    if (blankIndex < blanks.length - 1) {
      event.preventDefault()
      inputRefs.current[blankIndex + 1]?.focus()
    }
  }

  if (result) {
    const diagnostic = !result.correct && !result.revealed ? formatErrorDiagnostic(result.errorCode) : null
    return (
      <DrillPanel>
        <div className="frost frost-strong flex flex-col gap-4 rounded-lg p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={'text-sm font-semibold ' +
                (result.correct ? 'text-[var(--accent-teal-ink)]' : 'text-[var(--accent-danger)]')}>
                {result.correct ? 'Correct' : 'Missed'}
              </span>
              {extraFeedback}
            </div>
            {starButton}
          </div>
          {diagnostic && (
            <p className="text-sm font-semibold text-[var(--accent-terracotta)]">{diagnostic}</p>
          )}
          <p lang="nl" className="text-xl leading-relaxed font-medium text-[var(--ink)] wrap-anywhere">
            {segments.map((segment, segIndex) => {
              if (segment.kind === 'text') return <Fragment key={segIndex}>{segment.text}</Fragment>
              const blankResult = result.results[segment.index]
              const ok = blankResult?.correct
              return (
                <span key={segIndex}
                  className={'inline-block rounded-sm px-1.5 py-0.5 font-semibold ' +
                    (ok
                      ? 'bg-[var(--surface-teal-soft)] text-[var(--accent-teal-ink)]'
                      : 'bg-[var(--surface-terracotta-soft)] text-[var(--accent-terracotta)]')}>
                  {segment.blank.answer}
                </span>
              )
            })}
          </p>
          {result.accentOnly && (
            <p className="text-sm text-[var(--ink-muted)]">
              Exact spelling{' '}
              <strong lang="nl" className="font-semibold text-[var(--ink)]">
                {blanks.map(b => b.answer).join(' / ')}
              </strong>
            </p>
          )}
          {!result.correct && !result.revealed && (
            <div className="flex flex-col gap-1.5 border-t border-black/10 pt-3 text-sm">
              {result.results.filter(r => !r.correct).map(r => (
                <div key={r.index} className="flex items-baseline justify-between gap-3">
                  <span lang="nl" className="font-medium text-[var(--accent-danger)] line-through wrap-anywhere">{r.typed}</span>
                  <span lang="nl" className="font-semibold text-[var(--accent-teal-ink)] wrap-anywhere">{r.blank.answer}</span>
                </div>
              ))}
            </div>
          )}
          {en && <p lang="en" className="text-base text-[var(--ink-muted)] wrap-anywhere">{en}</p>}
          {audioUrl && (
            <div className="flex flex-wrap items-center gap-3">
              <DrillAudioButton url={audioUrl} lemma={lemma} replay={replay} />
            </div>
          )}
          {starError}
        </div>
      </DrillPanel>
    )
  }

  return (
    <DrillPanel actions={
      <button type="submit" form={formId} disabled={!allFilled} className={primary + ' w-full'}>Check</button>
    }>
      <form id={formId} onSubmit={event => { event.preventDefault(); submit(false) }} className="flex flex-col gap-3">
        <div className="frost frost-strong rounded-lg p-5 sm:p-6">
          {(article || en) && (
            <div className="mb-4 flex flex-wrap items-center justify-center gap-2 text-center">
              {article && <ArticlePill article={article} />}
              {en && <p lang="en" className="text-base text-[var(--ink-muted)] wrap-anywhere">{en}</p>}
            </div>
          )}
          <div lang="nl" className="flex flex-wrap items-center justify-center gap-x-1 gap-y-2 text-center text-xl leading-relaxed font-medium text-[var(--ink)]">
            {segments.map((segment, segIndex) => {
              if (segment.kind === 'text') {
                return <span key={segIndex} className="whitespace-pre-wrap">{segment.text}</span>
              }
              const { index: blankIndex, blank } = segment
              const widthCh = Math.min(18, Math.max(5, Array.from(blank.answer).length + 2))
              return (
                <input
                  key={segIndex}
                  ref={el => { inputRefs.current[blankIndex] = el }}
                  value={inputs[blankIndex] ?? ''}
                  onFocus={() => setActiveBlank(blankIndex)}
                  onChange={event => {
                    const value = event.target.value
                    setInputs(prev => prev.map((curr, i) => (i === blankIndex ? value : curr)))
                  }}
                  onKeyDown={event => handleKeyDown(event, blankIndex)}
                  lang="nl"
                  type="text"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint={blankIndex < blanks.length - 1 ? 'next' : 'done'}
                  aria-label={blankLabel(blank, blankIndex, blanks.length)}
                  style={{ width: `${widthCh}ch` }}
                  className="inline-block min-h-[44px] max-w-full rounded-sm border border-black/20 bg-white/90 px-2.5 text-center text-base font-semibold text-[var(--ink)] focus:border-[var(--accent-noun)] focus:outline-none"
                />
              )
            })}
          </div>
          {hintLevels.some(level => level > 0) && (
            <div lang="nl" className="mt-4 flex flex-wrap items-center justify-center gap-3 text-base font-medium tracking-wider text-[var(--ink-muted)] wrap-anywhere">
              {blanks.map((blank, i) => (hintLevels[i] ?? 0) > 0 && (
                <span key={i}>{buildSpellingHint(blank.answer, hintLevels[i])}</span>
              ))}
            </div>
          )}
          {audioUrl && (
            <div className="mt-4 flex flex-col items-center gap-1">
              <DrillAudioButton url={audioUrl} lemma={lemma} replay={replay} />
            </div>
          )}
        </div>
        <div className="flex items-center justify-between gap-2 px-1">
          <button type="button" disabled={!anyHintLeft} onClick={revealHint}
            className="inline-flex min-h-[44px] items-center gap-1.5 px-2 text-sm font-medium text-[var(--ink-muted)] disabled:opacity-40">
            <Icon name="bulb" size={16} /> Hint
          </button>
          <div className="flex items-center gap-2">
            {secondaryAction}
            <button type="button" onClick={() => submit(true)}
              className="inline-flex min-h-[44px] items-center px-2 text-sm font-medium text-[var(--ink-muted)]">
              Show answer
            </button>
          </div>
        </div>
      </form>
    </DrillPanel>
  )
}

export function DrillClozeCard(session: DrillCardProps<ClozeItem>) {
  const { item, index, replay, starButton, starError, answer } = session
  return (
    <DrillClozeForm
      nl={item.nl}
      en={item.en}
      blanks={item.blanks}
      audioUrl={item.audio_url}
      lemma={item.lemma}
      article={item.article}
      index={index}
      replay={replay}
      starButton={starButton}
      starError={starError}
      onSubmit={answer}
    />
  )
}
