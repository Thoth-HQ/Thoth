import { useT } from '../i18n/messages'
import type { ReactNode } from 'react'
import { audioPlayer } from '../audio/player'
import { tokenizeDutchSentence } from '../session/tokenize'
import type { WordExample } from '../types/api'
import { AudioStatus } from './AudioStatus'
import { Icon } from './Icons'

export type Lookup = (token: string) => void

export function TokenizedSentence({ nl, targetForms, onLookup, className }: {
  nl: string
  targetForms: string[]
  onLookup: Lookup
  className: string
}) {
  const tokens = tokenizeDutchSentence(nl, targetForms)
  const nodes: ReactNode[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token.lookupToken) {
      nodes.push(token.text)
      continue
    }
    const button = (
      <button type="button" key={`w-${i}`} onClick={() => onLookup(token.lookupToken!)}
        className={'inline min-h-0 min-w-0 max-w-full rounded-sm text-left text-[var(--ink)] transition-colors hover:bg-black/5 hover:underline hover:decoration-black/30 hover:underline-offset-4 focus-visible:bg-black/5 active:bg-black/10' +
          (token.highlighted ? ' font-bold' : '')}>
        {token.text}
      </button>
    )
    const next = tokens[i + 1]
    const attach = next && !next.lookupToken ? next.text.match(/^[^\s]+/)?.[0] : undefined
    if (attach) {
      nodes.push(<span key={`p-${i}`} className="whitespace-nowrap">{button}{attach}</span>)
      const rest = next.text.slice(attach.length)
      if (rest) nodes.push(rest)
      i++
    } else {
      nodes.push(button)
    }
  }
  return <p lang="nl" className={className}>{nodes}</p>
}

export function ExampleSentence({ example, onLookup, trailing }: {
  example: WordExample
  onLookup: Lookup
  trailing?: ReactNode
}) {
  const t = useT()
  const url = example.audio_url
  return (
    <div className={'grid items-start gap-2 [&_[role=status]]:col-span-full ' +
      (trailing ? 'grid-cols-[minmax(0,1fr)_auto_auto]' : 'grid-cols-[minmax(0,1fr)_auto]')}>
      <TokenizedSentence nl={example.nl} targetForms={example.target_forms} onLookup={onLookup}
        className="min-w-0 text-lg leading-8 break-words" />
      <button type="button" aria-label={t('Play example')} className="grid min-h-[44px] min-w-[44px] place-items-center"
        onClick={() => void audioPlayer.play(url, { text: example.nl })}><Icon name="sound" size={20} /></button>
      {trailing}
      <AudioStatus url={url} text={example.nl} />
    </div>
  )
}
