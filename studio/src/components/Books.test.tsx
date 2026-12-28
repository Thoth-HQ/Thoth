import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetMemoryBooksForTest } from '../storage/booksDb.ts'
import type { LocalBookRecord } from '../types.ts'
import { AudioReader } from './AudioReader.tsx'
import { BookImport } from './BookImport.tsx'
import { BooksShelf } from './BooksShelf.tsx'
import { EpubReader } from './EpubReader.tsx'

const SAMPLE_EPUB_BOOK: LocalBookRecord = {
  key: '1:book-1',
  id: 'book-1',
  userId: '1',
  kind: 'epub',
  title: 'Het Diner',
  author: 'Herman Koch',
  createdAt: '2026-12-28T10:00:00Z',
  updatedAt: '2026-12-28T10:00:00Z',
  chapters: [
    { id: 'ch-1', title: 'Aperitief', paragraphs: ['Wij bestelden het voorgerecht.'] },
    { id: 'ch-2', title: 'Hoofdgerecht', paragraphs: ['De rekening kwam later.'] },
  ],
  chapterIndex: 0,
  bookmarks: [],
  progressRatio: 0.25,
}

const SAMPLE_AUDIO_BOOK: LocalBookRecord = {
  key: '1:audio-1',
  id: 'audio-1',
  userId: '1',
  kind: 'audio',
  title: 'Podcast Aflevering 1',
  fileName: 'podcast-1.mp3',
  createdAt: '2026-12-28T10:00:00Z',
  updatedAt: '2026-12-28T10:00:00Z',
  chapters: [],
  chapterIndex: 0,
  bookmarks: [],
  progressRatio: 0,
  cues: [
    { start_ms: 0, duration_ms: 4000, text: 'Welkom bij de Nederlandse podcast.' },
  ],
}

describe('Books Shelf, Import, EPUB & Audio Readers', () => {
  beforeEach(() => {
    resetMemoryBooksForTest()
  })

  it('filters local books client-side on BooksShelf', () => {
    const onOpenBook = vi.fn()
    render(
      <BooksShelf
        lang="en"
        isMobile={false}
        books={[SAMPLE_EPUB_BOOK, SAMPLE_AUDIO_BOOK]}
        loading={false}
        onOpenBook={onOpenBook}
        onOpenImport={vi.fn()}
        onDeleteBook={vi.fn()}
      />,
    )

    expect(screen.getByText('Het Diner')).toBeInTheDocument()
    expect(screen.getByText('Podcast Aflevering 1')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Filter books...'), {
      target: { value: 'Diner' },
    })

    expect(screen.getByText('Het Diner')).toBeInTheDocument()
    expect(screen.queryByText('Podcast Aflevering 1')).not.toBeInTheDocument()
  })

  it('imports pasted Dutch text via BookImport and omits Private browser pill', async () => {
    const onImported = vi.fn()
    render(
      <BookImport
        lang="en"
        userId="1"
        isMobile={false}
        onCancel={vi.fn()}
        onImported={onImported}
      />,
    )

    expect(screen.queryByText(/Private — stored in this browser only/i)).not.toBeInTheDocument()
    expect(screen.getByText(/DRM-free files only/i)).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Title (optional)'), {
      target: { value: 'Korte Oefening' },
    })
    fireEvent.change(screen.getByPlaceholderText('Paste Dutch prose here...'), {
      target: { value: 'Vandaag lezen wij een nieuw boek.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open in reader' }))

    await waitFor(() => {
      expect(onImported).toHaveBeenCalledTimes(1)
    })
    const importedBook = onImported.mock.calls[0][0] as LocalBookRecord
    expect(importedBook.title).toBe('Korte Oefening')
    expect(importedBook.kind).toBe('txt')
  })

  it('renders EpubReader with breadcrumb, TOC, bookmark, and click-word lookup', () => {
    const onSelectWord = vi.fn()
    const onChangeChapter = vi.fn()
    const onToggleBookmark = vi.fn()

    render(
      <EpubReader
        lang="en"
        book={SAMPLE_EPUB_BOOK}
        selectedSentence=""
        selectedWordKey=""
        highlights={{}}
        lemmaMap={{}}
        readingAudio={false}
        onBackToShelf={vi.fn()}
        onChangeChapter={onChangeChapter}
        onToggleBookmark={onToggleBookmark}
        onToggleReadAudio={vi.fn()}
        onPauseReadAudio={vi.fn()}
        onSelectWord={onSelectWord}
      />,
    )

    expect(screen.getByText('Het Diner')).toBeInTheDocument()
    expect(screen.getByText('Ch. 1')).toBeInTheDocument()

    // Click word in chapter
    fireEvent.click(screen.getByText('voorgerecht'))
    expect(onSelectWord).toHaveBeenCalledWith('voorgerecht', 'Wij bestelden het voorgerecht.')

    // Open TOC and switch to Chapter 2
    fireEvent.click(screen.getByRole('button', { name: 'TOC' }))
    fireEvent.click(screen.getByText('Hoofdgerecht'))
    expect(onChangeChapter).toHaveBeenCalledWith(1)

    // Toggle bookmark
    fireEvent.click(screen.getByRole('button', { name: 'Bookmark' }))
    expect(onToggleBookmark).toHaveBeenCalledWith(0)
  })

  it('renders AudioReader with waveform fallback, seek/speed/auto-pause controls, and clickable transcript', () => {
    const onSelectWord = vi.fn()

    render(
      <AudioReader
        lang="en"
        book={SAMPLE_AUDIO_BOOK}
        selectedSentence=""
        selectedWordKey=""
        highlights={{}}
        lemmaMap={{}}
        onBackToShelf={vi.fn()}
        onAttachCues={vi.fn()}
        onUpdatePosition={vi.fn()}
        onSelectWord={onSelectWord}
      />,
    )

    expect(screen.getByText('podcast-1.mp3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '-5s' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+5s' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Auto-pause' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Playback speed' })).toHaveTextContent('1×')

    fireEvent.click(screen.getByText('podcast'))
    expect(onSelectWord).toHaveBeenCalledWith('podcast', 'Welkom bij de Nederlandse podcast.')
  })
})
