import { afterEach, expect, it, vi } from 'vitest'
import type { ExportResult } from '../types/api'
import {
  buildExportFile, countExportItems, downloadExportFile, formatExportAnkiTsv, formatExportCsv, formatExportMarkdown,
} from './exportData'

const date = '2026-03-01T12:00:00Z'
const note = { word_id: 1, lemma: 'huis', article: 'het', en: 'house', note: 'a|b\r\nc', updated_at: date }
const data: ExportResult = {
  scope: 'all', exported_at: date,
  words: [{ ...note, pos: 'common noun', plural: 'huizen', nl: 'woning', example_nl: 'Mijn\thuis',
    example_en: 'My house', status: 'learned', is_favorite: true, reps: 4, lapses: 2, consecutive_lapses: 2 }],
  notes: [note, { ...note, word_id: 2, lemma: 'boek', en: 'book', note: 'read' }],
  sentences: [{ id: 8, word_id: null, nl: 'Ik\nlees.', en: 'I\tread.', source_type: 'manual', created_at: date }],
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('counts each word once and escapes Markdown table cells', () => {
  expect(countExportItems(data)).toBe(3)
  const md = formatExportMarkdown(data)
  expect(md).toContain('# Thoth Export\n\nExported: 2026-03-01\n\n## Words')
  expect(md).toContain('a\\|b c')
  expect(md.split('## Notes')[1]).not.toContain('het huis')
  expect(md).toContain('het boek')
  expect(md).toContain('## Saved Sentences')
  const notes = formatExportMarkdown({ ...data, scope: 'notes', words: [], sentences: [] })
  expect(notes).toContain('het huis')
  expect(notes).not.toContain('## Words')
  expect(notes).not.toContain('## Saved Sentences')
})

it('emits scoped CSV headers and quotes commas, newlines and double quotes', () => {
  const csv = formatExportCsv({ ...data, scope: 'notes', notes: [{ ...note, note: 'a,"b"\r\nc' }] })
  expect(csv).toBe('\uFEFFlemma,article,en,note,updated_at\r\nhuis,het,house,"a,""b""\r\nc",' + date + '\r\n')
  expect(formatExportCsv({ ...data, scope: 'sentences' })).toMatch(/^\uFEFFnl,en,source_type,created_at\r\n/)
  expect(formatExportCsv({ ...data, scope: 'weak' }).split('\r\n')[0]).toBe(
    '\uFEFFlemma,article,pos,plural,en,nl,example_nl,example_en,status,is_favorite,reps,lapses,note,updated_at')
  const all = formatExportCsv(data)
  expect(all.startsWith('\uFEFFtype,lemma,')).toBe(true)
  expect(all.match(/^(word|note|sentence),/gm)).toEqual(['word,', 'note,', 'sentence,'])
  expect(all).toContain('note,boek,')
})

it.each(['=', '+', '-', '@', '\t', '\r', '  ='])('neutralizes CSV prefix %j', prefix => {
  const csv = formatExportCsv({ ...data, scope: 'notes', notes: [{ ...note, note: prefix + '1' }] })
  expect(csv).toContain("'" + prefix + '1')
})

it('keeps Anki records on one line with five fields and sanitized tags', () => {
  const lines = formatExportAnkiTsv(data).split('\n')
  expect(lines.slice(0, 3)).toEqual(['#separator:tab', '#html:false', '#columns:Front\tBack\tExample\tNote\tTags'])
  expect(lines.slice(3).map(line => line.split('\t'))).toEqual([
    ['het huis', 'house', 'Mijn huis — My house', 'a|b c', 'thoth learned favorite weak common_noun'],
    ['het boek', 'book', '', 'read', 'thoth note'],
    ['Ik lees.', 'I read.', '', '', 'thoth sentence manual'],
  ])
})

it('selects file names, content and UTC fallback dates', () => {
  expect(buildExportFile(data, 'markdown')).toEqual({
    filename: 'thoth-all-2026-03-01.md', mimeType: 'text/markdown;charset=utf-8', content: formatExportMarkdown(data),
  })
  expect(buildExportFile(data, 'anki-tsv').filename).toBe('thoth-all-2026-03-01.tsv')
  vi.useFakeTimers().setSystemTime(new Date('2026-04-04T23:00:00Z'))
  expect(buildExportFile({ ...data, exported_at: '' }, 'csv').filename).toBe('thoth-all-2026-04-04.csv')
})

it('downloads a temporary blob and revokes its URL after one minute', () => {
  vi.useFakeTimers()
  const revokeObjectURL = vi.fn()
  const createObjectURL = vi.fn(() => 'blob:test')
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
  const file = buildExportFile(data, 'csv')
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.isConnected).toBe(true)
    expect(this.download).toBe(file.filename)
    expect(this.href).toBe('blob:test')
  })
  downloadExportFile(file)
  expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob))
  expect(click).toHaveBeenCalledOnce()
  expect(document.querySelector('a[download]')).toBeNull()
  vi.advanceTimersByTime(59_999)
  expect(revokeObjectURL).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:test')
})

it('leaves unavailable grammar fields empty', () => {
  const word = { ...data.words[0], article: null, pos: null, plural: null }
  const sample = { ...data, words: [word] }
  expect(formatExportMarkdown(sample)).toContain('| huis |  |  | house |')
  expect(formatExportAnkiTsv(sample)).toContain('\nhuis\thouse\t')
  expect(formatExportCsv(sample)).toContain('word,huis,,,,house,')
})

it('omits empty Markdown sections and emits only headers for empty exports', () => {
  const empty: ExportResult = { ...data, scope: 'all', words: [], notes: [], sentences: [] }
  expect(formatExportMarkdown(empty)).toBe('# Thoth Export\n\nExported: 2026-03-01\n')
  expect(formatExportCsv(empty).match(/\r\n/g)).toHaveLength(1)
  expect(formatExportAnkiTsv(empty).split('\n')).toEqual([
    '#separator:tab', '#html:false', '#columns:Front\tBack\tExample\tNote\tTags',
  ])
})
