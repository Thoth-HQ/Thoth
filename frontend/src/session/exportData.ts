import { getPreferences } from './preferences'
import { translate, gloss, pickText } from '../i18n/messages'
import type { ExportFormat, ExportNote, ExportResult, ExportWord } from '../types/api'

function extraNotes(data: ExportResult) {
  const ids = new Set(data.words.map(word => word.word_id))
  return data.notes.filter(note => !ids.has(note.word_id))
}

export function countExportItems(data: ExportResult): number {
  return data.words.length + extraNotes(data).length + data.sentences.length
}

function exportDate(data: ExportResult) {
  return data.exported_at.slice(0, 10) || new Date().toISOString().slice(0, 10)
}

function headword(word: ExportNote) {
  return [word.article, word.lemma].filter(Boolean).join(' ')
}

function example(word: ExportWord) {
  return [word.example_nl, pickText(getPreferences().language, word.example_en, word.example_zh)].filter(Boolean).join(' — ')
}

function markdownRow(cells: string[]) {
  const values = cells.map(cell => cell.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' '))
  return '| ' + values.join(' | ') + ' |'
}

export function formatExportMarkdown(data: ExportResult): string {
  const lines = ['# ' + translate('Thoth Export'), '', translate('Exported:') + ' ' + exportDate(data)]
  function section(title: string, columns: string[], rows: string[][]) {
    if (!rows.length) return
    lines.push('', '## ' + title, '', markdownRow(columns), markdownRow(columns.map(() => '---')))
    for (const row of rows) lines.push(markdownRow(row))
  }

  section(translate('Words'), [translate('Word'), translate('Part of speech'), translate('Plural'), translate('English'), translate('Dutch'), translate('Example'), translate('Status'), translate('Note')],
    data.words.map(w => [headword(w), w.pos ?? '', w.plural ?? '', gloss(w), w.nl, example(w), w.status, w.note]))
  const notes = data.scope === 'notes' ? data.notes : data.scope === 'all' ? extraNotes(data) : []
  section(translate('Notes'), [translate('Word'), translate('English'), translate('Note')], notes.map(n => [headword(n), gloss(n), n.note]))
  section(translate('Saved Sentences'), [translate('Dutch'), translate('English'), translate('Source')], data.sentences.map(s => [s.nl, gloss(s), s.source_type]))
  return lines.join('\n') + '\n'
}

const wordColumns = ['lemma', 'article', 'pos', 'plural', 'en', 'nl', 'example_nl', 'example_en',
  'status', 'is_favorite', 'reps', 'lapses', 'note', 'updated_at'] as const
const noteColumns = ['lemma', 'article', 'en', 'note', 'updated_at'] as const
const sentenceColumns = ['nl', 'en', 'source_type', 'created_at'] as const

function csvCell(value: unknown) {
  let text = String(value ?? '')
  if (/^\s*[=+@\t\r-]/.test(text)) text = "'" + text
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
}

function csvTable<T>(columns: readonly (keyof T & string)[], rows: T[]) {
  const chinese = getPreferences().language === 'zh'
  const headers = columns.map(key => chinese && (key === 'en' || key === 'example_en') ? key.replace(/en$/, 'zh') : key)
  const lines = [headers.join(',')]
  for (const row of rows) lines.push(columns.map((key, index) => csvCell(headers[index] !== key
    ? pickText('zh', String(row[key] ?? ''), (row as Record<string, string>)[headers[index]])
    : row[key])).join(','))
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}

export function formatExportCsv(data: ExportResult): string {
  if (data.scope === 'notes') return csvTable(noteColumns, data.notes)
  if (data.scope === 'sentences') return csvTable(sentenceColumns, data.sentences)
  if (data.scope !== 'all') return csvTable(wordColumns, data.words)

  const rows = [
    ...data.words.map(word => ({ ...word, type: 'word' })),
    ...extraNotes(data).map(note => ({ ...note, type: 'note' })),
    ...data.sentences.map(sentence => ({ ...sentence, type: 'sentence' })),
  ]
  return csvTable<Record<string, unknown>>(['type', ...wordColumns, 'source_type', 'created_at'], rows)
}

function ankiRow(front: string, back: string, sample: string, note: string, tags: string[]) {
  const safeTags = tags.filter(Boolean).map(tag => tag.trim().replace(/[^\p{L}\p{N}_-]+/gu, '_'))
  return [front, back, sample, note, safeTags.join(' ')].map(field => field.replace(/[\t\r\n]+/g, ' ')).join('\t')
}

export function formatExportAnkiTsv(data: ExportResult): string {
  const lines = ['#separator:tab', '#html:false', '#columns:Front\tBack\tExample\tNote\tTags']
  for (const word of data.words) {
    const tags = ['thoth', word.status]
    if (word.is_favorite) tags.push('favorite')
    if (word.pos) tags.push(word.pos)
    lines.push(ankiRow(headword(word), gloss(word), example(word), word.note, tags))
  }
  for (const note of extraNotes(data)) {
    lines.push(ankiRow(headword(note), gloss(note), '', note.note, ['thoth', 'note']))
  }
  for (const sentence of data.sentences) {
    lines.push(ankiRow(sentence.nl, gloss(sentence), '', '', ['thoth', 'sentence', sentence.source_type]))
  }
  return lines.join('\n')
}

const formats = {
  markdown: { extension: 'md', mime: 'text/markdown', format: formatExportMarkdown },
  csv: { extension: 'csv', mime: 'text/csv', format: formatExportCsv },
  'anki-tsv': { extension: 'tsv', mime: 'text/tab-separated-values', format: formatExportAnkiTsv },
}

export function buildExportFile(data: ExportResult, format: ExportFormat) {
  const { extension, mime, format: render } = formats[format]
  return {
    filename: 'thoth-' + data.scope + '-' + exportDate(data) + '.' + extension,
    mimeType: mime + ';charset=utf-8',
    content: render(data),
  }
}

export function downloadExportFile(file: ReturnType<typeof buildExportFile>): void {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([file.content], { type: file.mimeType }))
  try {
    link.href = url
    link.download = file.filename
    document.body.appendChild(link)
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}
