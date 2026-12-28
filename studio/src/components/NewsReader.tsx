import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { formatArticleChannel, formatChannel, formatDate, pickMeaning, t } from '../i18n.ts'
import type {
  Language,
  LookupResult,
  StudioContentResponse,
  VocabHighlight,
} from '../types.ts'
import { segmentDutchSentences, tokenizeSentence } from '../utils/segmenter.ts'
import {
  BookmarkIcon,
  CheckIcon,
  ChevronLeftIcon,
  PauseIcon,
  PlayIcon,
  SentenceMarkIcon,
  SpeakerIcon,
} from './Icons.tsx'

interface NewsReaderProps {
  lang: Language
  isDemo: boolean
  isMobile: boolean
  content: StudioContentResponse
  selectedSentence: string
  selectedWordKey: string
  separablePrefix?: string | null
  activeArticle?: 'de' | 'het' | null
  highlights: Record<string, VocabHighlight>
  lemmaMap: Record<string, string>
  hoverGloss: boolean
  savingDone: boolean
  readingAudio: boolean
  onToggleReadAudio: () => void
  onPauseReadAudio: () => void
  onBackToList?: () => void
  onToggleDone: () => void
  onSelectWord: (surface: string, sentence: string) => void
  onSelectSentence: (sentence: string) => void
  onLookupForGloss: (word: string) => Promise<LookupResult | null>
  onSpeakText: (text: string) => void
  onSaveExcerpt: (text: string) => void
}

interface GlossPopover {
  text: string
  x: number
  y: number
}

interface ExcerptBar {
  text: string
  x: number
  y: number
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

export function NewsReader({
  lang,
  isDemo,
  isMobile,
  content,
  selectedSentence,
  selectedWordKey,
  separablePrefix,
  activeArticle,
  highlights,
  lemmaMap,
  hoverGloss,
  savingDone,
  readingAudio,
  onToggleReadAudio,
  onPauseReadAudio,
  onBackToList,
  onToggleDone,
  onSelectWord,
  onSelectSentence,
  onLookupForGloss,
  onSpeakText,
  onSaveExcerpt,
}: NewsReaderProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const dwellTimerRef = useRef<number | null>(null)
  const [gloss, setGloss] = useState<GlossPopover | null>(null)
  const [excerpt, setExcerpt] = useState<ExcerptBar | null>(null)

  const segmentedBlocks = useMemo(
    () =>
      content.paragraphs.map(block => ({
        type: block.type,
        sentences: block.type === 'heading' ? [block.text] : segmentDutchSentences(block.text),
      })),
    [content.paragraphs],
  )

  useEffect(() => {
    setGloss(null)
    setExcerpt(null)
  }, [content.item.id, hoverGloss])

  useEffect(() => {
    function handleDocMouseDown(e: globalThis.MouseEvent) {
      const target = e.target as HTMLElement | null
      if (target?.closest('.excerpt-bar')) return
      setExcerpt(null)
    }
    document.addEventListener('mousedown', handleDocMouseDown)
    return () => document.removeEventListener('mousedown', handleDocMouseDown)
  }, [])

  useEffect(() => {
    return () => {
      if (dwellTimerRef.current !== null) {
        window.clearTimeout(dwellTimerRef.current)
      }
    }
  }, [])

  function clearDwell() {
    if (dwellTimerRef.current !== null) {
      window.clearTimeout(dwellTimerRef.current)
      dwellTimerRef.current = null
    }
    setGloss(null)
  }

  function handleTokenMouseEnter(e: MouseEvent<HTMLSpanElement>, word: string) {
    if (!hoverGloss || !word) return
    clearDwell()
    const rect = e.currentTarget.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top - 8
    dwellTimerRef.current = window.setTimeout(async () => {
      const result = await onLookupForGloss(word)
      if (!result) return
      const meaning = pickMeaning(result, lang)
      if (!meaning) return
      const label = result.lemma && result.lemma.toLowerCase() !== word.toLowerCase()
        ? `${result.lemma} — ${meaning}`
        : meaning
      setGloss({ text: label, x, y })
    }, 300)
  }

  function handleMouseUp() {
    const sel = window.getSelection?.()
    const selectedText = sel?.toString().trim() ?? ''
    if (!selectedText || !sel || sel.rangeCount === 0) {
      setExcerpt(null)
      return
    }
    const anchorNode = sel.anchorNode
    if (anchorNode && containerRef.current && !containerRef.current.contains(anchorNode)) {
      setExcerpt(null)
      return
    }
    const range = sel.getRangeAt(0)
    const rect = range.getBoundingClientRect()
    const x = rect.left + rect.width / 2 || 240
    const y = Math.max(64, rect.top - 10)
    setExcerpt({ text: selectedText, x, y })
  }

  function handleTokenClick(e: MouseEvent<HTMLSpanElement>, word: string, sentence: string) {
    const selectedText = window.getSelection?.()?.toString().trim() ?? ''
    if (selectedText) {
      return
    }
    e.stopPropagation()
    if (readingAudio) {
      onPauseReadAudio()
    }
    if (e.altKey) {
      onSelectSentence(sentence)
      return
    }
    onSelectWord(word, sentence)
  }

  function handleSentenceClick(e: MouseEvent<HTMLSpanElement>, sentence: string) {
    const selectedText = window.getSelection?.()?.toString().trim() ?? ''
    if (selectedText) return
    if (e.altKey) {
      e.stopPropagation()
      onSelectSentence(sentence)
    }
  }

  const isDone = content.item.progress?.status === 'done'
  const dateLabel = formatDate(content.item.published_at, lang)

  return (
    <div className="reader-column" ref={containerRef} onMouseUp={handleMouseUp}>
      <div className="reader-utility-bar">
        <div className="reader-breadcrumb">
          {isMobile && onBackToList && (
            <button
              type="button"
              className="back-btn"
              aria-label={t(lang, 'backToList')}
              onClick={onBackToList}
            >
              <ChevronLeftIcon />
            </button>
          )}
          <span className="article-channel">
            {isMobile
              ? formatChannel(content.item.channel, content.item.source)
              : formatArticleChannel(content.item.channel, content.item.source)}
          </span>
          {!isMobile && dateLabel && (
            <>
              <span className="breadcrumb-sep" aria-hidden="true">/</span>
              <span className="article-date">{dateLabel}</span>
            </>
          )}
        </div>

        <div className="reader-utility-actions">
          <button
            type="button"
            className={`utility-btn${readingAudio ? ' active' : ''}`}
            aria-pressed={readingAudio}
            onClick={onToggleReadAudio}
          >
            {readingAudio ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
            <span>{readingAudio ? t(lang, 'pauseAudio') : t(lang, 'playAudio')}</span>
          </button>

          {!isDemo && (
            <button
              type="button"
              className={`status-toggle${isDone ? ' done' : ''}`}
              disabled={savingDone}
              onClick={onToggleDone}
            >
              {isDone && <CheckIcon size={13} />}
              <span>{isDone ? t(lang, 'done') : t(lang, 'markDone')}</span>
            </button>
          )}
        </div>
      </div>

      <h1 className="article-title" lang="nl">
        {content.item.title}
      </h1>

      <div className="article-body">
        {segmentedBlocks.map((block, blockIdx) => {
          if (block.type === 'heading') {
            return (
              <h2 key={blockIdx} className="article-heading" lang="nl">
                {block.sentences[0]}
              </h2>
            )
          }
          return (
            <p key={blockIdx} className="para" lang="nl">
              {block.sentences.map((sentence, sentIdx) => {
                const isSelectedSent = sentence === selectedSentence
                const tokens = tokenizeSentence(sentence)
                return (
                  <span key={`${blockIdx}-${sentIdx}`}>
                    <span
                      className={`sent${isSelectedSent ? ' selected' : ''}`}
                      onClick={e => handleSentenceClick(e, sentence)}
                    >
                      <button
                        type="button"
                        className="sent-margin-btn"
                        aria-label={t(lang, 'selectSentence')}
                        title={t(lang, 'selectSentence')}
                        onClick={e => {
                          e.stopPropagation()
                          onSelectSentence(sentence)
                        }}
                      >
                        <SentenceMarkIcon />
                      </button>
                      {tokens.map((tok, tokIdx) => {
                        if (tok.isWhitespace || !tok.word) {
                          return <span key={tokIdx}>{tok.raw}</span>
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
                          <span key={tokIdx}>
                            {tok.lead}
                            <span
                              className={cls}
                              data-word={tok.normalized}
                              onClick={e => handleTokenClick(e, tok.word, sentence)}
                              onMouseEnter={e => handleTokenMouseEnter(e, tok.word)}
                              onMouseLeave={clearDwell}
                            >
                              {tok.word}
                            </span>
                            {tok.trail}
                          </span>
                        )
                      })}
                    </span>
                    {sentIdx < block.sentences.length - 1 ? ' ' : ''}
                  </span>
                )
              })}
            </p>
          )
        })}
      </div>

      {gloss && (
        <div
          className="hover-gloss"
          role="tooltip"
          style={{ left: `${gloss.x}px`, top: `${gloss.y}px` }}
        >
          {gloss.text}
        </div>
      )}

      {excerpt && (
        <div
          className="excerpt-bar"
          role="toolbar"
          aria-label="Selection actions"
          style={{ left: `${excerpt.x}px`, top: `${excerpt.y}px` }}
        >
          <button
            type="button"
            className="excerpt-btn"
            onClick={() => {
              onSpeakText(excerpt.text)
              setExcerpt(null)
            }}
          >
            <SpeakerIcon />
            <span>{t(lang, 'excerptListen')}</span>
          </button>
          {!isDemo && (
            <button
              type="button"
              className="excerpt-btn"
              onClick={() => {
                onSaveExcerpt(excerpt.text)
                setExcerpt(null)
              }}
            >
              <BookmarkIcon />
              <span>{t(lang, 'excerptSave')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}
