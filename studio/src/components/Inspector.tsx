import { useState } from 'react'
import { formatPos, pickMeaning, t } from '../i18n.ts'
import type { DeckSummary, Language, LookupRelatedLemma, LookupResult, SavedWordItem } from '../types.ts'
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  PlusIcon,
  SpeakerIcon,
} from './Icons.tsx'

type InspectorTab = 'inspect' | 'saved'

interface InspectorProps {
  lang: Language
  isDemo: boolean
  isMobile: boolean
  mobileOpen: boolean
  onCloseMobile: () => void
  selectedSurface: string
  selectedSentence: string
  lookup: LookupResult | null
  lookupLoading: boolean
  isPlayingAudio: boolean
  privateDecks: DeckSummary[]
  selectedDeckId: number | null
  includeSentence: boolean
  isPromoted: boolean
  promoting: boolean
  promoteError: string | null
  savedWords: SavedWordItem[]
  onSelectDeckId: (deckId: number | null) => void
  onToggleIncludeSentence: (checked: boolean) => void
  onSpeakWord: () => void
  onSpeakSentence: () => void
  onPromote: () => void
  onSelectAlternative: (word: string) => void
}

function normalizePosKey(pos: string | null | undefined): string {
  const p = (pos || '').trim().toLowerCase()
  if (p === 'adjective' || p === 'adj' || p === 'adj.') return 'adj'
  if (p === 'preposition' || p === 'prep' || p === 'prep.') return 'prep'
  if (p === 'noun') return 'noun'
  if (p === 'verb') return 'verb'
  return p
}

function buildAlsoChips(lookup: LookupResult | null, lang: Language): Array<{ label: string; lemma: string; tag?: string }> {
  if (!lookup) return []
  const chips: Array<{ label: string; lemma: string; tag?: string }> = []
  const seen = new Set<string>()

  if (lookup.related_lemmas && lookup.related_lemmas.length > 0) {
    for (const rel of lookup.related_lemmas as LookupRelatedLemma[]) {
      const sepNorm = (rel.separable || '').toLowerCase()
      const tag =
        rel.tag ||
        (sepNorm === 'sep'
          ? t(lang, 'sepTag')
          : sepNorm === 'insep'
            ? t(lang, 'insepTag')
            : rel.article || (rel.pos ? formatPos(lang, rel.pos) : undefined))
      const key = `${rel.lemma.toLowerCase()}:${tag || ''}`
      if (seen.has(key)) continue
      seen.add(key)
      chips.push({
        label: rel.syllables || rel.lemma,
        lemma: rel.lemma,
        tag,
      })
    }
    return chips
  }

  // Fallback to alternate entries or alternatives
  if (lookup.entries && lookup.entries.length > 1) {
    for (const entry of lookup.entries.slice(1, 3)) {
      const tag = entry.article || formatPos(lang, entry.pos)
      const key = `${lookup.lemma.toLowerCase()}:${tag}`
      if (seen.has(key)) continue
      seen.add(key)
      chips.push({
        label: lookup.lemma,
        lemma: lookup.lemma,
        tag,
      })
    }
  }

  if (lookup.alternatives && lookup.alternatives.length > 0) {
    for (const alt of lookup.alternatives.slice(0, 3)) {
      const key = alt.toLowerCase()
      if (seen.has(key) || key === lookup.lemma.toLowerCase()) continue
      seen.add(key)
      chips.push({ label: alt, lemma: alt })
    }
  }

  return chips
}

export function Inspector({
  lang,
  isDemo,
  isMobile,
  mobileOpen,
  onCloseMobile,
  selectedSurface,
  selectedSentence,
  lookup,
  lookupLoading,
  isPlayingAudio,
  privateDecks,
  selectedDeckId,
  includeSentence,
  isPromoted,
  promoting,
  promoteError,
  savedWords,
  onSelectDeckId,
  onToggleIncludeSentence,
  onSpeakWord,
  onSpeakSentence,
  onPromote,
  onSelectAlternative,
}: InspectorProps) {
  const [activeTab, setActiveTab] = useState<InspectorTab>('inspect')
  const [detailOpen, setDetailOpen] = useState(true)
  const [deckOpen, setDeckOpen] = useState(true)
  const [contextOpen, setContextOpen] = useState(true)

  const hasStudioDeck = privateDecks.some(d => d.name.toLowerCase() === 'studio')
  const headword = lookup?.syllables?.trim() || lookup?.lemma || selectedSurface
  const rawPos = lookup?.pos || lookup?.poses?.[0] || ''
  const posKey = normalizePosKey(rawPos)
  const posLabel = formatPos(lang, rawPos)
  const article = lookup?.article === 'de' || lookup?.article === 'het' ? lookup.article : null
  const meaning = pickMeaning(lookup, lang)
  const alsoChips = buildAlsoChips(lookup, lang)

  const sepValue = (lookup?.separable || '').toLowerCase()
  const hasConjugation = Boolean(
    posKey === 'verb' &&
      lookup?.conjugation &&
      (lookup.conjugation.present_sg ||
        lookup.conjugation.past_sg ||
        lookup.conjugation.past_pl ||
        lookup.conjugation.past_part),
  )
  const hasDegrees = Boolean(
    posKey === 'adj' &&
      lookup?.degrees &&
      (lookup.degrees.comparative || lookup.degrees.superlative),
  )
  const hasCollocations = Boolean(
    posKey === 'prep' && lookup?.collocations && lookup.collocations.length > 0,
  )
  const hasNounPlural = Boolean(posKey === 'noun' && lookup?.plural)
  const showDetailCard = hasConjugation || hasDegrees || hasCollocations || hasNounPlural

  const content = (
    <div className="inspector-inner">
      {isMobile && (
        <div className="sheet-handle-row">
          <div className="sheet-handle" aria-hidden="true" />
          <button
            type="button"
            className="sheet-close-btn"
            aria-label={t(lang, 'close')}
            onClick={onCloseMobile}
          >
            <CloseIcon size={15} />
          </button>
        </div>
      )}

      <div className="inspector-tabs" role="tablist" aria-label="Inspector tabs">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'inspect'}
          className={`inspector-tab${activeTab === 'inspect' ? ' active' : ''}`}
          onClick={() => setActiveTab('inspect')}
        >
          {t(lang, 'inspectTab')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'saved'}
          className={`inspector-tab${activeTab === 'saved' ? ' active' : ''}`}
          onClick={() => setActiveTab('saved')}
        >
          <span>{t(lang, 'savedTab')}</span>
          {savedWords.length > 0 && <span className="tab-count">{savedWords.length}</span>}
        </button>
      </div>

      {activeTab === 'saved' ? (
        <div className="saved-words-list">
          {savedWords.length === 0 ? (
            <div className="inspector-empty">{t(lang, 'noSavedWords')}</div>
          ) : (
            savedWords.map(item => (
              <button
                key={item.lemma}
                type="button"
                className="saved-word-row"
                onClick={() => {
                  setActiveTab('inspect')
                  onSelectAlternative(item.lemma)
                }}
              >
                <div className="saved-word-head">
                  <span className="saved-word-lemma" lang="nl">
                    {item.syllables || item.lemma}
                  </span>
                  {item.article && (
                    <span className={`article-pill ${item.article}`}>{item.article}</span>
                  )}
                </div>
                {item.meaning && <div className="saved-word-meaning">{item.meaning}</div>}
              </button>
            ))
          )}
        </div>
      ) : (
        <div className="inspector-scroll">
          {!selectedSurface && !selectedSentence && (
            <div className="inspector-empty">{t(lang, 'selectWord')}</div>
          )}

          {selectedSurface && (
            <div className="inspector-head-card">
              {/* Row 1: syllable headword + POS/grammar pills to its right */}
              <div className="headword-row">
                <span className="headword" lang="nl">
                  {headword}
                </span>
                <div className="headword-badges">
                  {posLabel && <span className="pos-badge">{posLabel}</span>}
                  {posKey === 'noun' && article && (
                    <span className={`article-pill ${article}`}>{article}</span>
                  )}
                  {posKey !== 'noun' && article && (
                    <span className={`article-pill ${article}`}>{article}</span>
                  )}
                  {posKey === 'verb' && sepValue === 'sep' && (
                    <span className="grammar-pill">{t(lang, 'sepTag')}</span>
                  )}
                  {posKey === 'verb' && sepValue === 'insep' && (
                    <span className="grammar-pill">{t(lang, 'insepTag')}</span>
                  )}
                  {posKey === 'verb' && lookup?.auxiliary && (
                    <span className="grammar-pill aux-pill">{lookup.auxiliary}</span>
                  )}
                </div>
              </div>

              {/* Row 2: [🔊 NL] to the LEFT of the IPA phonetic transcription */}
              <div className="phonetic-row">
                <button
                  type="button"
                  className={`speak-pill${isPlayingAudio ? ' playing' : ''}`}
                  onClick={onSpeakWord}
                >
                  <SpeakerIcon />
                  <span>NL</span>
                </button>
                {lookup?.ipa && <span className="ipa">{lookup.ipa}</span>}
              </div>

              {/* Definition */}
              {lookupLoading ? (
                <p className="muted-note">{t(lang, 'loading')}</p>
              ) : meaning ? (
                <p className="meaning">{meaning}</p>
              ) : (
                <p className="muted-note">{t(lang, 'noDefinition')}</p>
              )}

              {/* Multi-POS / dual-verb switcher chips */}
              {alsoChips.length > 0 && (
                <div className="also-chips">
                  {alsoChips.map((chip, idx) => (
                    <button
                      key={`${chip.lemma}-${chip.tag || idx}`}
                      type="button"
                      className="also-chip"
                      onClick={() => onSelectAlternative(chip.lemma)}
                    >
                      <span className="also-prefix">{t(lang, 'alternatives')}</span>
                      <span className="also-lemma" lang="nl">{chip.label}</span>
                      {chip.tag && <span className="also-tag">{chip.tag}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Collapsible POS-specific Detail / Conjugation section */}
          {selectedSurface && showDetailCard && (
            <section className="inspector-section">
              <button
                type="button"
                className="section-toggle"
                aria-expanded={detailOpen}
                onClick={() => setDetailOpen(prev => !prev)}
              >
                {detailOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
                <span>{hasConjugation ? t(lang, 'conjugation') : t(lang, 'detail')}</span>
              </button>

              {detailOpen && (
                <div className="section-body">
                  {hasNounPlural && (
                    <div className="detail-kv">
                      <span className="detail-key">{t(lang, 'plural')}</span>
                      <span className="detail-val" lang="nl">{lookup?.plural}</span>
                    </div>
                  )}

                  {hasConjugation && lookup?.conjugation && (
                    <div className="conj-grid">
                      {lookup.conjugation.present_sg && (
                        <div className="conj-cell">
                          <span className="conj-label">{t(lang, 'presentSg')}</span>
                          <span className="conj-form" lang="nl">{lookup.conjugation.present_sg}</span>
                        </div>
                      )}
                      {lookup.conjugation.past_sg && (
                        <div className="conj-cell">
                          <span className="conj-label">{t(lang, 'pastSg')}</span>
                          <span className="conj-form" lang="nl">{lookup.conjugation.past_sg}</span>
                        </div>
                      )}
                      {lookup.conjugation.past_pl && (
                        <div className="conj-cell">
                          <span className="conj-label">{t(lang, 'pastPl')}</span>
                          <span className="conj-form" lang="nl">{lookup.conjugation.past_pl}</span>
                        </div>
                      )}
                      {lookup.conjugation.past_part && (
                        <div className="conj-cell">
                          <span className="conj-label">{t(lang, 'pastPart')}</span>
                          <span className="conj-form" lang="nl">{lookup.conjugation.past_part}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {hasDegrees && lookup?.degrees && (
                    <div className="degrees-grid">
                      <div className="degree-cell">
                        <span className="conj-label">{t(lang, 'positive')}</span>
                        <span className="conj-form" lang="nl">{lookup.lemma}</span>
                      </div>
                      <div className="degree-cell">
                        <span className="conj-label">{t(lang, 'comparative')}</span>
                        <span className="conj-form" lang="nl">{lookup.degrees.comparative || '—'}</span>
                      </div>
                      <div className="degree-cell">
                        <span className="conj-label">{t(lang, 'superlative')}</span>
                        <span className="conj-form" lang="nl">{lookup.degrees.superlative || '—'}</span>
                      </div>
                    </div>
                  )}

                  {hasCollocations && lookup?.collocations && (
                    <div className="collocation-list">
                      {lookup.collocations.map((col, idx) => (
                        <span key={idx} className="collocation-chip" lang="nl">
                          {col}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* Collapsible Deck section */}
          {selectedSurface && !isDemo && (
            <section className="inspector-section">
              <button
                type="button"
                className="section-toggle"
                aria-expanded={deckOpen}
                onClick={() => setDeckOpen(prev => !prev)}
              >
                {deckOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
                <span>{t(lang, 'deck')}</span>
              </button>

              {deckOpen && (
                <div className="section-body action-section">
                  <div className="deck-row">
                    <label className="field-label" htmlFor="studio-deck-select">
                      {t(lang, 'deck')}
                    </label>
                    <select
                      id="studio-deck-select"
                      className="deck-select"
                      value={selectedDeckId === null ? '' : String(selectedDeckId)}
                      onChange={e => onSelectDeckId(e.target.value ? Number(e.target.value) : null)}
                    >
                      {!hasStudioDeck && <option value="">Studio</option>}
                      {privateDecks.map(deck => (
                        <option key={deck.id} value={String(deck.id)}>
                          {deck.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  {selectedSentence && (
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={includeSentence}
                        onChange={e => onToggleIncludeSentence(e.target.checked)}
                      />
                      <span>{t(lang, 'includeSentence')}</span>
                    </label>
                  )}

                  <button
                    type="button"
                    className={`promote-btn${isPromoted ? ' saved' : ''}`}
                    disabled={promoting || lookupLoading}
                    onClick={onPromote}
                  >
                    {isPromoted ? (
                      <>
                        <CheckIcon size={15} />
                        <span>{t(lang, 'inDeck')}</span>
                      </>
                    ) : (
                      <>
                        <PlusIcon />
                        <span>{promoting ? t(lang, 'adding') : t(lang, 'addWord')}</span>
                      </>
                    )}
                  </button>

                  {promoteError && (
                    <p className="inline-error" role="alert">
                      {promoteError}
                    </p>
                  )}
                </div>
              )}
            </section>
          )}

          {/* Collapsible Context Sentence section with inline speaker icon at start, NO bottom Listen/Save */}
          {selectedSentence && (
            <section className="inspector-section">
              <button
                type="button"
                className="section-toggle"
                aria-expanded={contextOpen}
                onClick={() => setContextOpen(prev => !prev)}
              >
                {contextOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
                <span>{t(lang, 'contextSentence')}</span>
              </button>

              {contextOpen && (
                <div className="section-body">
                  <div className="context-sentence-row">
                    <button
                      type="button"
                      className="inline-speaker-btn"
                      aria-label={t(lang, 'listen')}
                      title={t(lang, 'listen')}
                      onClick={onSpeakSentence}
                    >
                      <SpeakerIcon />
                    </button>
                    <p className="sentence-quote" lang="nl">
                      {selectedSentence}
                    </p>
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {!isMobile && (
        <div className="inspector-footer" aria-hidden="true">
          <span className="kbd-item"><kbd>J/K</kbd> Sentence</span>
          <span className="kbd-item"><kbd>A</kbd> Deck</span>
          <span className="kbd-item"><kbd>S</kbd> Save</span>
          <span className="kbd-item"><kbd>Space</kbd> Play</span>
        </div>
      )}
    </div>
  )

  if (isMobile) {
    if (!mobileOpen) return null
    return (
      <div className="mobile-sheet-backdrop" onClick={onCloseMobile}>
        <aside
          className="inspector inspector-mobile-sheet"
          aria-label="Inspector"
          onClick={e => e.stopPropagation()}
        >
          {content}
        </aside>
      </div>
    )
  }

  return (
    <aside className="inspector" aria-label="Inspector">
      {content}
    </aside>
  )
}
