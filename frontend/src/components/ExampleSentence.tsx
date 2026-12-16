import type { ReactNode } from 'react'
import { audioPlayer } from '../audio/player'
import { tokenizeDutchSentence } from '../session/tokenize'
import type { WordExample } from '../types/api'
import { AudioStatus } from './AudioStatus'
import { Icon } from './Icons'

export type Lookup = (token: string) => void

export function ExampleSentence({ example, onLookup, trailing }: {
  example: WordExample
  onLookup: Lookup
  trailing?: ReactNode
}) {
  const url = example.audio_url
  return (
    <div className={'grid items-start gap-2 [&_[role=status]]:col-span-full ' +
      (url && trailing ? 'grid-cols-[minmax(0,1fr)_auto_auto]' : 'grid-cols-[minmax(0,1fr)_auto]')}>
      <p lang="nl" className="min-w-0 text-lg leading-8 wrap-anywhere">
        {tokenizeDutchSentence(example.nl, example.target_forms).map(({ text, lookupToken, highlighted }, i) =>
          lookupToken ? <button type="button" key={i} onClick={() => onLookup(lookupToken)}
            className={'inline min-h-0 min-w-0 max-w-full rounded-sm text-left text-[var(--ink)] transition-colors hover:bg-black/5 hover:underline hover:decoration-black/30 hover:underline-offset-4 focus-visible:bg-black/5 active:bg-black/10' +
              (highlighted ? ' font-bold' : '')}>{text}</button> : text)}
      </p>
      {url && <button type="button" aria-label="Play example" className="grid min-h-[44px] min-w-[44px] place-items-center"
        onClick={() => void audioPlayer.play(url)}><Icon name="sound" size={20} /></button>}
      {trailing}
      <AudioStatus url={url} />
    </div>
  )
}
