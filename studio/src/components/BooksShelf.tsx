import { useMemo, useState } from 'react'
import { t } from '../i18n.ts'
import type { Language, LocalBookRecord } from '../types.ts'
import {
  ArrowUpRightIcon,
  BooksIcon,
  FileTextIcon,
  HeadphonesIcon,
  PlusIcon,
  SearchIcon,
  ThothIbisIcon,
  TrashIcon,
} from './Icons.tsx'

interface BooksShelfProps {
  lang: Language
  isMobile: boolean
  books: LocalBookRecord[]
  loading: boolean
  onOpenBook: (book: LocalBookRecord) => void
  onOpenImport: () => void
  onDeleteBook: (id: string) => void
  onChangeLang?: (lang: Language) => void
}

function formatKindBadge(kind: LocalBookRecord['kind']): string {
  switch (kind) {
    case 'epub':
      return 'EPUB'
    case 'audio':
      return 'AUDIO'
    case 'pdf':
      return 'PDF'
    default:
      return 'TEXT'
  }
}

export function BooksShelf({
  lang,
  isMobile,
  books,
  loading,
  onOpenBook,
  onOpenImport,
  onDeleteBook,
  onChangeLang,
}: BooksShelfProps) {
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return books
    return books.filter(
      b =>
        b.title.toLowerCase().includes(q) ||
        (b.author && b.author.toLowerCase().includes(q)) ||
        b.kind.toLowerCase().includes(q),
    )
  }, [books, query])

  return (
    <div className="books-shelf">
      <div className="books-shelf-header">
        <div className="books-shelf-title-row">
          <div className="mobile-list-brand">
            {isMobile && <ThothIbisIcon size={22} />}
            <h1 className="books-shelf-title">{t(lang, 'books')}</h1>
          </div>
          {isMobile && (
            <div className="mobile-list-actions">
              {onChangeLang && (
                <button
                  type="button"
                  className="mobile-lang-pill"
                  onClick={() => onChangeLang(lang === 'en' ? 'zh' : 'en')}
                >
                  {lang === 'en' ? 'EN' : '中文'}
                </button>
              )}
              <a className="mobile-back-app" href="/" aria-label={t(lang, 'app')}>
                <span>Thoth</span>
                <ArrowUpRightIcon />
              </a>
            </div>
          )}
        </div>

        <div className="books-shelf-toolbar">
          <div className="search-wrap books-search">
            <SearchIcon />
            <input
              className="search-input"
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={t(lang, 'filterBooks')}
              aria-label={t(lang, 'filterBooks')}
            />
          </div>
          <button type="button" className="btn-primary-md" onClick={onOpenImport}>
            <PlusIcon />
            <span>{t(lang, 'importBook')}</span>
          </button>
        </div>
      </div>

      {loading ? (
        <div className="books-empty">{t(lang, 'loading')}</div>
      ) : filtered.length === 0 ? (
        <div className="books-empty">
          <p>{books.length === 0 ? t(lang, 'noBooks') : t(lang, 'noItems')}</p>
          {books.length === 0 && (
            <button type="button" className="btn-primary-md" onClick={onOpenImport}>
              <PlusIcon />
              <span>{t(lang, 'importBook')}</span>
            </button>
          )}
        </div>
      ) : (
        <div className="books-grid">
          {filtered.map(book => {
            const pct = Math.round(Math.min(1, Math.max(0, book.progressRatio || 0)) * 100)
            return (
              <article key={book.id} className="book-card">
                <button
                  type="button"
                  className="book-card-main"
                  onClick={() => onOpenBook(book)}
                >
                  <div className="book-card-top">
                    <span className={`book-kind-badge kind-${book.kind}`}>
                      {book.kind === 'audio' ? (
                        <HeadphonesIcon size={13} />
                      ) : book.kind === 'epub' ? (
                        <BooksIcon size={13} />
                      ) : (
                        <FileTextIcon size={13} />
                      )}
                      <span>{formatKindBadge(book.kind)}</span>
                    </span>
                    <span className="book-pct-label">{`${pct}%`}</span>
                  </div>

                  <h2 className="book-card-title" lang="nl">
                    {book.title}
                  </h2>

                  {book.author && <div className="book-card-author">{book.author}</div>}

                  <div className="book-progress-track" aria-hidden="true">
                    <div className="book-progress-fill" style={{ width: `${pct}%` }} />
                  </div>
                </button>

                <button
                  type="button"
                  className="book-delete-btn"
                  aria-label={`${t(lang, 'deleteBook')} ${book.title}`}
                  title={t(lang, 'deleteBook')}
                  onClick={() => onDeleteBook(book.id)}
                >
                  <TrashIcon size={14} />
                </button>
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
