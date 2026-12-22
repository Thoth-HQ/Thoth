import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { formatErrorDiagnostic } from '../session/practice'
import { buildSpellingHint, maxSpellingHints, type SpellingCheckResult, type SpellingDiff } from '../session/spelling'
import { DrillAudioButton, DrillPanel, type DrillCardProps } from './DrillSession'
import { Icon } from './Icons'
import { primary } from './StudySession'

interface AnswerProps<T> {
  session: DrillCardProps<T>
  word: { lemma: string; audio_word_url: string | null }
  heading: ReactNode
  gloss?: string
  children: ReactNode
  extraFeedback?: ReactNode
  secondaryAction?: ReactNode
}

interface TypingProps<T> extends AnswerProps<T> {
  target: string
  inputLabel: string
  placeholder: string
  expectedLabel: string
  errorCode: string
  classifyError?: (input: string, item: T, revealed: boolean) => string
  check: (input: string, item: T) => SpellingCheckResult
  paradigm?: (correct: boolean) => ReactNode
}

export function DrillTypingForm<T>(props: TypingProps<T>) {
  const { session, target, inputLabel, placeholder, expectedLabel, errorCode, classifyError, check, children, paradigm, extraFeedback, secondaryAction } = props
  const formId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [input, setInput] = useState('')
  const [hintLevel, setHintLevel] = useState(0)
  const [result, setResult] = useState<(SpellingCheckResult & { revealed: boolean; errorCode?: string }) | null>(null)

  useEffect(() => {
    if (!session.index) return
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [session.index])

  function submit(revealed: boolean) {
    if (result || (!revealed && !input.trim())) return
    const checked = check(revealed ? '' : input, session.item)
    const correct = !revealed && checked.correct
    const code = correct ? undefined : (classifyError ? classifyError(input, session.item, revealed) : errorCode)
    setResult({ ...checked, correct, revealed, errorCode: code })
    session.answer({
      correct, hintUsed: hintLevel > 0, revealed, errorCode: code,
    })
  }

  if (result) {
    return (
      <DrillPanel>
        <DrillAnswerHeader session={session} word={props.word} result={result} heading={props.heading} gloss={props.gloss} extraFeedback={extraFeedback}>
          {!result.correct && !result.revealed && (
            <DrillSpellingDiff diff={result.diff} expectedLabel={expectedLabel} />
          )}
          {paradigm?.(result.correct)}
        </DrillAnswerHeader>
      </DrillPanel>
    )
  }

  return (
    <DrillPanel actions={
      <button type="submit" form={formId} disabled={!input.trim()} className={primary + ' w-full'}>Check</button>
    }>
      <div className="frost frost-strong rounded-lg p-6 text-center">
        {children}
        {hintLevel > 0 && (
          <p lang="nl" className="mt-4 text-lg font-medium tracking-wider text-[var(--ink-muted)] wrap-anywhere">
            {buildSpellingHint(target, hintLevel)}
          </p>
        )}
      </div>
      <form id={formId} onSubmit={event => { event.preventDefault(); submit(false) }} className="flex flex-col gap-2">
        <input ref={inputRef} value={input} onChange={event => setInput(event.target.value)}
          lang="nl" type="text" autoComplete="off" autoCorrect="off" autoCapitalize="none"
          spellCheck={false} enterKeyHint="done" aria-label={inputLabel} placeholder={placeholder}
          className="frost frost-strong min-h-[52px] w-full rounded-md px-4 text-center text-base font-medium text-[var(--ink)] placeholder:text-[var(--ink-soft)]" />
        <div className="flex items-center justify-between gap-2 px-1">
          <button type="button" disabled={hintLevel >= maxSpellingHints(target)} onClick={() => setHintLevel(level => level + 1)}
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

function DrillAnswerHeader<T>({ session, word, result, heading, gloss, children, extraFeedback }:
  AnswerProps<T> & { result: SpellingCheckResult & { revealed?: boolean; errorCode?: string } }) {
  const diagnostic = !result.correct && !result.revealed ? formatErrorDiagnostic(result.errorCode) : null
  return (
    <div className="frost frost-strong flex flex-col gap-4 rounded-lg p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className={'text-sm font-semibold ' +
            (result.correct ? 'text-[var(--accent-teal-ink)]' : 'text-[var(--accent-danger)]')}>
            {result.correct ? 'Correct' : 'Missed'}
          </span>
          {extraFeedback}
        </div>
        {session.starButton}
      </div>
      {diagnostic && (
        <p className="text-sm font-semibold text-[var(--accent-terracotta)]">{diagnostic}</p>
      )}
      <div>
        {heading}
        {result.outcome === 'accent' && (
          <p className="mt-2 text-sm text-[var(--ink-muted)]">
            Exact spelling <strong lang="nl" className="font-semibold text-[var(--ink)]">{result.matchedTarget}</strong>
          </p>
        )}
        {gloss && <p lang="en" className="mt-2 text-base text-[var(--ink-muted)] wrap-anywhere">{gloss}</p>}
      </div>
      {children}
      {word.audio_word_url && (
        <div className="flex flex-wrap items-center gap-3">
          <DrillAudioButton url={word.audio_word_url} lemma={word.lemma} replay={session.replay} />
        </div>
      )}
      {session.starError}
    </div>
  )
}

function DrillSpellingDiff({ diff, expectedLabel }: { diff: SpellingDiff; expectedLabel: string }) {
  return (
    <div className="flex flex-col gap-2 border-t border-black/10 pt-3 text-sm">
      {(['typed', 'expected'] as const).map(row => (
        <div key={row} className="flex items-baseline justify-between gap-3">
          <span className="shrink-0 text-[var(--ink-muted)]">{row === 'typed' ? 'Your answer' : expectedLabel}</span>
          <span lang="nl" className="text-right font-medium wrap-anywhere">
            {diff[row].map((cell, i) => (
              <span key={i} className={cell.status === 'match' ? undefined : cell.status === 'wrong'
                ? 'font-semibold text-[var(--accent-danger)] line-through'
                : 'font-semibold text-[var(--accent-teal-ink)] underline decoration-2'}>
                {cell.char}
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  )
}
