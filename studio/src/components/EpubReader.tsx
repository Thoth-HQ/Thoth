import { useMemo, useState, type MouseEvent } from 'react'
import { t } from '../i18n.ts'
import type { Language, LocalBookRecord, VocabHighlight } from '../types.ts'
import { segmentDutchSentences, tokenizeSentence } from '../utils/segmenter.ts'
import {
  BookmarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ListIcon,
  PauseIcon,
  PlayIcon,
} from './Icons.tsx'

interface EpubReaderProps {
  lang: Language
  book: LocalBookRecord
  selectedSentence: string
  selectedWordKey: string
  separablePrefix?: string | null
  activeArticle?: 'de' | 'het' | null
  highlights: Record<string, VocabHighlight>
  lemmaMap: Record<string, string>
  readingAudio: boolean
  onBackToShelf: () => void
  onChangeChapter: (chapterIndex: number) => void
  onToggleBookmark: (chapterIndex: number) => void
  onToggleReadAudio: (sentences: string[]) => void
  onPauseReadAudio: () => void
  onSelectWord: (surface: string, sentence: string) => void
}

function getTokenHighlight(
  normalized: string,
  highlights: Record<string, VocabHighlight>,
  lemmaMap: Record<string, string>,
): 'lapse' | 'learned' | null {
  if (!normalized) return null
  const mappedLemma = lemmaMap[normalized]
  const entry = highlights[normalized] ?? (mappedLemma ? highlights[mappedLemma] : undefined)
  if (!entry) return null
  if (entry.lapses >= 2) return 'lapse'
  if (entry.status === 'learned') return 'learned'
  return null
}

export function EpubReader({
  lang,
  book,
  selectedSentence,
  selectedWordKey,
  separablePrefix,
  activeArticle,
  highlights,
  lemmaMap,
  readingAudio,
  onBackToShelf,
  onChangeChapter,
  onToggleBookmark,
  onToggleReadAudio,
  onPauseReadAudio,
  onSelectWord,
}: EpubReaderProps) {
  const [tocOpen, setTocOpen] = useState(false)

  const chapterIdx = Math.min(Math.max(0, book.chapterIndex), Math.max(0, book.chapters.length - 1))
  const chapter = book.chapters[chapterIdx]
  const isBookmarked = book.bookmarks.includes(chapterIdx)

  const segmentedParagraphs = useMemo(
    () => (chapter?.paragraphs ?? []).map(p => segmentDutchSentences(p)),
    [chapter],
  )

  const allChapterSentences = useMemo(
    () => segmentedParagraphs.flat(),
    [segmentedParagraphs],
  )

  function handleWordClick(e: MouseEvent<HTMLSpanElement>, word: string, sentence: string) {
    const selectedText = window.getSelection?.()?.toString().trim() ?? ''
    if (selectedText) return
    e.stopPropagation()
    if (readingAudio) {
      onPauseReadAudio()
    }
    onSelectWord(word, sentence)
  }

  const chapterLabel = lang === 'zh'
    ? `${t(lang, 'chapterShort')} ${chapterIdx + 1} 章`
    : `${t(lang, 'chapterShort')} ${chapterIdx + 1}`

  return (
    <div className="reader-column epub-reader">
      <div className="reader-utility-bar">
        <div className="reader-breadcrumb">
          <button
            type="button"
            className="back-btn"
            aria-label={t(lang, 'backToList')}
            onClick={onBackToShelf}
          >
            <ChevronLeftIcon />
          </button>
          <span className="epub-breadcrumb-title" lang="nl">{book.title}</span>
          <span className="breadcrumb-sep" aria-hidden="true">/</span>
          <span className="article-date">{chapterLabel}</span>
        </div>

        <div className="reader-utility-actions">
          {book.chapters.length > 1 && (
            <button
              type="button"
              className={`utility-btn${tocOpen ? ' active' : ''}`}
              aria-expanded={tocOpen}
              onClick={() => setTocOpen(prev => !prev)}
            >
              <ListIcon size={13} />
              <span>{t(lang, 'toc')}</span>
            </button>
          )}

          <button
            type="button"
            className={`utility-btn${isBookmarked ? ' active' : ''}`}
            aria-pressed={isBookmarked}
            aria-label={isBookmarked ? t(lang, 'bookmarked') : t(lang, 'bookmark')}
            onClick={() => onToggleBookmark(chapterIdx)}
          >
            <BookmarkIcon filled={isBookmarked} />
          </button>

          <button
            type="button"
            className={`utility-btn${readingAudio ? ' active' : ''}`}
            aria-pressed={readingAudio}
            onClick={() => onToggleReadAudio(allChapterSentences)}
          >
            {readingAudio ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
            <span>{readingAudio ? t(lang, 'pauseAudio') : t(lang, 'playAudio')}</span>
          </button>
        </div>
      </div>

      {tocOpen && (
        <div className="epub-toc-drawer" role="navigation" aria-label={t(lang, 'toc')}>
          {book.chapters.map((ch, idx) => (
            <button
              key={ch.id}
              type="button"
              className={`epub-toc-item${idx === chapterIdx ? ' active' : ''}`}
              onClick={() => {
                onPauseReadAudio()
                onChangeChapter(idx)
                setTocOpen(false)
              }}
            >
              <span className="epub-toc-num">{`${idx + 1}.`}</span>
              <span className="epub-toc-name" lang="nl">{ch.title}</span>
              {book.bookmarks.includes(idx) && <BookmarkIcon filled />}
            </button>
          ))}
        </div>
      )}

      {chapter && (
        <>
          <h1 className="article-title" lang="nl">
            {chapter.title}
          </h1>

          <div className="article-body">
            {segmentedParagraphs.map((sentences, pIdx) => (
              <p key={pIdx} className="para" lang="nl">
                {sentences.map((sentence, sIdx) => {
                  const isSelectedSent = sentence === selectedSentence
                  const tokens = tokenizeSentence(sentence)
                  return (
                    <span key={`${pIdx}-${sIdx}`}>
                      <span className={`sent${isSelectedSent ? ' selected' : ''}`}>
                        {tokens.map((tok, tIdx) => {
                          if (tok.isWhitespace || !tok.word) {
                            return <span key={tIdx}>{tok.raw}</span>
                          }
                          const hl = getTokenHighlight(tok.normalized, highlights, lemmaMap)
                          const isActive =
                            Boolean(tok.normalized) &&
                            tok.normalized === selectedWordKey &&
                            isSelectedSent
                          const isLinkedPrefix =
                            Boolean(separablePrefix) &&
                            isSelectedSent &&
                            tok.normalized === separablePrefix &&
                            tok.normalized !== selectedWordKey
                          const toneClass =
                            isActive && activeArticle === 'het'
                              ? 'active-het'
                              : isActive
                                ? 'active'
                                : isLinkedPrefix
                                  ? 'active-linked'
                                  : ''
                          const cls = [
                            'tok',
                            hl === 'lapse' ? 'lapse' : hl === 'learned' ? 'learned' : '',
                            toneClass,
                          ]
                            .filter(Boolean)
                            .join(' ')
                          return (
                            <span key={tIdx}>
                              {tok.lead}
                              <span
                                className={cls}
                                data-word={tok.normalized}
                                onClick={e => handleWordClick(e, tok.word, sentence)}
                              >
                                {tok.word}
                              </span>
                              {tok.trail}
                            </span>
                          )
                        })}
                      </span>
                      {sIdx < sentences.length - 1 ? ' ' : ''}
                    </span>
                  )
                })}
              </p>
            ))}
          </div>
        </>
      )}

      {book.chapters.length > 1 && (
        <div className="epub-chapter-nav">
          <button
            type="button"
            className="utility-btn"
            disabled={chapterIdx <= 0}
            onClick={() => {
              onPauseReadAudio()
              onChangeChapter(chapterIdx - 1)
            }}
          >
            <ChevronLeftIcon size={14} />
            <span>{`${t(lang, 'chapterShort')} ${chapterIdx}`}</span>
          </button>

          <button
            type="button"
            className="utility-btn"
            disabled={chapterIdx >= book.chapters.length - 1}
            onClick={() => {
              onPauseReadAudio()
              onChangeChapter(chapterIdx + 1)
            }}
          >
            <span>{`${t(lang, 'chapterShort')} ${chapterIdx + 2}`}</span>
            <ChevronRightIcon size={14} />
          </button>
        </div>
      )}
    </div>
  )
}
