import type { SubtitleCue } from '../types.ts'

const TIMESTAMP_RE = /^(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{1,3})$/

function parseTimestampMs(raw: string): number | null {
  const match = raw.trim().match(TIMESTAMP_RE)
  if (!match) return null
  const hours = match[1] ? Number(match[1]) : 0
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  const frac = Number(match[4].padEnd(3, '0'))
  if (minutes > 59 || seconds > 59) return null
  return ((hours * 3600 + minutes * 60 + seconds) * 1000) + frac
}

function stripSubtitleMarkup(text: string): string {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

export function parseSubtitles(raw: string): SubtitleCue[] {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  if (!normalized) return []

  const blocks = normalized.split(/\n{2,}/)
  const cues: SubtitleCue[] = []

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
    if (lines.length === 0) continue

    const firstUpper = lines[0].toUpperCase()
    if (firstUpper.startsWith('WEBVTT') || firstUpper.startsWith('NOTE') || firstUpper.startsWith('STYLE') || firstUpper.startsWith('REGION')) {
      continue
    }

    const timingIdx = lines.findIndex(line => line.includes('-->'))
    if (timingIdx === -1) continue

    const timingLine = lines[timingIdx]
    const [startRaw, restRaw] = timingLine.split('-->')
    if (!startRaw || !restRaw) continue

    const endRaw = restRaw.trim().split(/\s+/)[0]
    const startMs = parseTimestampMs(startRaw)
    const endMs = parseTimestampMs(endRaw)
    if (startMs === null || endMs === null || endMs < startMs) continue

    const textLines = lines.slice(timingIdx + 1)
    const text = stripSubtitleMarkup(textLines.join(' '))
    if (!text) continue

    cues.push({
      start_ms: startMs,
      duration_ms: Math.max(0, endMs - startMs),
      text,
    })
  }

  return cues.sort((a, b) => a.start_ms - b.start_ms)
}
