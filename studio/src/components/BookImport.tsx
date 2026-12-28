import { useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { t } from '../i18n.ts'
import { BooksStorageError, saveBookForUser } from '../storage/booksDb.ts'
import type { Language, LocalBookRecord } from '../types.ts'
import { EpubDrmError, parseEpubBytes } from '../utils/epubParser.ts'
import { parseSubtitles } from '../utils/subtitles.ts'
import { ChevronLeftIcon, UploadMediaIcon } from './Icons.tsx'

interface BookImportProps {
  lang: Language
  userId: string
  isMobile: boolean
  onCancel: () => void
  onImported: (book: LocalBookRecord) => void
}

function makeBookId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `book-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function splitParagraphs(raw: string): string[] {
  return raw
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map(p => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function stripExtension(name: string): string {
  return name.replace(/\.[^.]+$/, '').trim() || 'Untitled'
}

export function BookImport({
  lang,
  userId,
  isMobile,
  onCancel,
  onImported,
}: BookImportProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [mobileTab, setMobileTab] = useState<'file' | 'paste'>('file')
  const [pasteTitle, setPasteTitle] = useState('')
  const [pasteBody, setPasteBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function persistAndOpen(book: Omit<LocalBookRecord, 'key' | 'userId'>) {
    try {
      const saved = await saveBookForUser(userId, book)
      onImported(saved)
    } catch (err) {
      if (err instanceof BooksStorageError && err.code === 'quota') {
        setError(t(lang, 'quotaError'))
      } else {
        setError(t(lang, 'importError'))
      }
    }
  }

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    setBusy(true)
    setError(null)
    const now = new Date().toISOString()
    const lowerName = file.name.toLowerCase()

    try {
      if (lowerName.endsWith('.epub')) {
        const buffer = await file.arrayBuffer()
        const parsed = parseEpubBytes(new Uint8Array(buffer), file.name)
        await persistAndOpen({
          id: makeBookId(),
          kind: 'epub',
          title: parsed.title,
          author: parsed.author,
          fileName: file.name,
          createdAt: now,
          updatedAt: now,
          chapters: parsed.chapters,
          chapterIndex: 0,
          bookmarks: [],
          progressRatio: 0,
        })
      } else if (lowerName.endsWith('.mp3') || lowerName.endsWith('.m4a') || file.type.startsWith('audio/')) {
        await persistAndOpen({
          id: makeBookId(),
          kind: 'audio',
          title: stripExtension(file.name),
          fileName: file.name,
          createdAt: now,
          updatedAt: now,
          chapters: [],
          chapterIndex: 0,
          bookmarks: [],
          progressRatio: 0,
          audioBlob: file,
          audioMimeType: file.type || (lowerName.endsWith('.m4a') ? 'audio/mp4' : 'audio/mpeg'),
          audioPositionSec: 0,
          cues: [],
        })
      } else if (lowerName.endsWith('.srt') || lowerName.endsWith('.vtt')) {
        const raw = await file.text()
        const cues = parseSubtitles(raw)
        const paragraphs = cues.length > 0 ? cues.map(c => c.text) : splitParagraphs(raw)
        await persistAndOpen({
          id: makeBookId(),
          kind: 'txt',
          title: stripExtension(file.name),
          fileName: file.name,
          createdAt: now,
          updatedAt: now,
          chapters: [{ id: 'ch-1', title: stripExtension(file.name), paragraphs }],
          chapterIndex: 0,
          bookmarks: [],
          progressRatio: 0,
          cues,
        })
      } else if (lowerName.endsWith('.txt')) {
        const raw = await file.text()
        const paragraphs = splitParagraphs(raw)
        if (paragraphs.length === 0) {
          setError(t(lang, 'importError'))
          return
        }
        await persistAndOpen({
          id: makeBookId(),
          kind: 'txt',
          title: stripExtension(file.name),
          fileName: file.name,
          createdAt: now,
          updatedAt: now,
          chapters: [{ id: 'ch-1', title: stripExtension(file.name), paragraphs }],
          chapterIndex: 0,
          bookmarks: [],
          progressRatio: 0,
        })
      } else if (lowerName.endsWith('.pdf')) {
        await persistAndOpen({
          id: makeBookId(),
          kind: 'pdf',
          title: stripExtension(file.name),
          fileName: file.name,
          createdAt: now,
          updatedAt: now,
          chapters: [{ id: 'ch-1', title: stripExtension(file.name), paragraphs: [t(lang, 'pdfNotice')] }],
          chapterIndex: 0,
          bookmarks: [],
          progressRatio: 0,
          pdfBlob: file,
        })
      } else {
        setError(t(lang, 'importError'))
      }
    } catch (err) {
      if (err instanceof EpubDrmError) {
        setError(t(lang, 'drmError'))
      } else {
        setError(t(lang, 'importError'))
      }
    } finally {
      setBusy(false)
    }
  }

  async function handlePasteSubmit(e: FormEvent) {
    e.preventDefault()
    const paragraphs = splitParagraphs(pasteBody)
    if (paragraphs.length === 0) return
    setBusy(true)
    setError(null)
    const now = new Date().toISOString()
    const title = pasteTitle.trim() || paragraphs[0].slice(0, 48)
    await persistAndOpen({
      id: makeBookId(),
      kind: 'txt',
      title,
      createdAt: now,
      updatedAt: now,
      chapters: [{ id: 'ch-1', title, paragraphs }],
      chapterIndex: 0,
      bookmarks: [],
      progressRatio: 0,
    })
    setBusy(false)
  }

  const showFilePane = !isMobile || mobileTab === 'file'
  const showPastePane = !isMobile || mobileTab === 'paste'

  return (
    <div className="book-import">
      <div className="book-import-header">
        <button type="button" className="back-btn" onClick={onCancel} aria-label={t(lang, 'backToList')}>
          <ChevronLeftIcon />
        </button>
        <h1 className="book-import-title">{t(lang, 'importBook')}</h1>
      </div>

      {isMobile && (
        <div className="import-segmented" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'file'}
            className={`segmented-btn${mobileTab === 'file' ? ' active' : ''}`}
            onClick={() => setMobileTab('file')}
          >
            {t(lang, 'chooseFile')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'paste'}
            className={`segmented-btn${mobileTab === 'paste' ? ' active' : ''}`}
            onClick={() => setMobileTab('paste')}
          >
            {t(lang, 'pasteText')}
          </button>
        </div>
      )}

      {error && (
        <div className="import-error-banner" role="alert">
          {error}
        </div>
      )}

      <div className="book-import-grid">
        {showPastePane && (
          <form className="import-card" onSubmit={handlePasteSubmit}>
            <h2 className="import-card-title">{t(lang, 'pasteText')}</h2>
            <input
              className="import-title-input"
              type="text"
              value={pasteTitle}
              onChange={e => setPasteTitle(e.target.value)}
              placeholder={t(lang, 'titlePlaceholder')}
              aria-label={t(lang, 'titlePlaceholder')}
            />
            <textarea
              className="import-textarea"
              value={pasteBody}
              onChange={e => setPasteBody(e.target.value)}
              placeholder={t(lang, 'pasteTextPlaceholder')}
              aria-label={t(lang, 'pasteText')}
              rows={10}
            />
            <button
              type="submit"
              className="promote-btn"
              disabled={busy || !pasteBody.trim()}
            >
              {busy ? t(lang, 'loading') : t(lang, 'importSubmit')}
            </button>
          </form>
        )}

        {showFilePane && (
          <div className="import-card import-file-card">
            <h2 className="import-card-title">{t(lang, 'chooseFile')}</h2>
            <input
              ref={fileInputRef}
              type="file"
              accept=".epub,.txt,.srt,.vtt,.mp3,.m4a,.pdf,audio/mpeg,audio/mp4"
              className="sr-only-input"
              aria-label={t(lang, 'chooseFile')}
              onChange={handleFileChange}
            />
            <button
              type="button"
              className="file-drop-zone"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              <span className="file-drop-cta">
                <UploadMediaIcon />
                <span>{t(lang, 'chooseFile')}</span>
              </span>
            </button>
            <div className="format-chips" aria-label={t(lang, 'chooseFileHint')}>
              {['.epub (DRM-free)', '.txt', '.srt', '.vtt', '.mp3', '.m4a', '.pdf'].map(ext => (
                <span key={ext} className="format-chip">{ext}</span>
              ))}
            </div>
            <p className="drm-notice">{t(lang, 'drmNotice')}</p>
          </div>
        )}
      </div>
    </div>
  )
}
