import { describe, expect, it } from 'vitest'
import { parseSubtitles } from './subtitles.ts'

describe('parseSubtitles', () => {
  it('parses WebVTT cues with cue settings and strips inline tags', () => {
    const vtt = `WEBVTT
Kind: captions
Language: nl

NOTE ignored comment

00:18.000 --> 00:24.500 align:start position:0%
<c>Goedenavond</c>, welkom bij het <i>NOS Journaal</i>.

00:25.100 --> 00:31.000
De regering neemt <00:26.000>nieuwe maatregelen.`

    expect(parseSubtitles(vtt)).toEqual([
      {
        start_ms: 18000,
        duration_ms: 6500,
        text: 'Goedenavond, welkom bij het NOS Journaal.',
      },
      {
        start_ms: 25100,
        duration_ms: 5900,
        text: 'De regering neemt nieuwe maatregelen.',
      },
    ])
  })

  it('parses SRT cues with comma decimals and hour timestamps', () => {
    const srt = `1
00:00:14,250 --> 00:00:20,750
In de spits komen er extra treinen.

2
01:02:03,000 --> 01:02:08,500
De nieuwe dienstregeling
gaat volgende maand in.`

    expect(parseSubtitles(srt)).toEqual([
      {
        start_ms: 14250,
        duration_ms: 6500,
        text: 'In de spits komen er extra treinen.',
      },
      {
        start_ms: 3723000,
        duration_ms: 5500,
        text: 'De nieuwe dienstregeling gaat volgende maand in.',
      },
    ])
  })

  it('skips malformed blocks and handles empty input', () => {
    const messy = `not a valid block

00:50.000 --> 00:40.000
Reversed timestamps should be ignored

00:10.000 --> 00:12.000
Valid cue text`

    expect(parseSubtitles(messy)).toEqual([
      {
        start_ms: 10000,
        duration_ms: 2000,
        text: 'Valid cue text',
      },
    ])
    expect(parseSubtitles('   \n\n  ')).toEqual([])
  })
})
