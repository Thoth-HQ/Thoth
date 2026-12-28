export type Language = 'en' | 'zh'
export type StudioMode = 'news' | 'watch' | 'books'
export type StudioSource = 'nos_news' | 'nos_mt'
export type ProgressStatus = 'unread' | 'in_progress' | 'done'
export type StatusFilter = 'all' | 'unread' | 'done'

export interface HealthResponse {
  status: string
  db: string
  allow_registration: boolean
  demo_enabled: boolean
}

export interface AuthUser {
  id: number
  email: string
  display_name?: string
  is_demo?: boolean
}

export interface AuthResult {
  token: string
  user: AuthUser
}

export interface DemoAuthResult extends AuthResult {
  reset?: boolean
}

export interface ServerPreferences {
  language: Language
  auto_play: boolean
  article_colors: boolean
  syllable_breaks: boolean
  review_batch_size: number
}

export interface PreferencesPatch {
  language?: Language
  auto_play?: boolean
  article_colors?: boolean
  syllable_breaks?: boolean
  review_batch_size?: number
}

export interface StudioItemProgress {
  status: ProgressStatus
  progress_sec: number
  scroll_ratio: number
}

export interface StudioMediaItem {
  id: number
  source: StudioSource
  external_id: string
  channel: string
  title: string
  url: string
  published_at: string
  duration_sec: number | null
  youtube_id: string | null
  summary: string | null
  progress: StudioItemProgress
}

export interface StudioItemsResponse {
  items: StudioMediaItem[]
  next_cursor: string | null
}

export interface StudioParagraph {
  type: 'paragraph' | 'heading'
  text: string
}

export interface SubtitleCue {
  start_ms: number
  duration_ms: number
  text: string
}

export interface StudioContentResponse {
  item: StudioMediaItem
  paragraphs: StudioParagraph[]
  youtube_id: string | null
  transcript_available: boolean
  cues: SubtitleCue[]
}

export interface StudioProgressUpdate {
  status: ProgressStatus
  progress_sec: number
  scroll_ratio: number
}

export interface StudioProgressResponse {
  media_item_id: number
  status: ProgressStatus
  progress_sec: number
  scroll_ratio: number
  updated_at: string
}

export interface VocabHighlight {
  word_id: number
  status: string
  lapses: number
  is_favorite: boolean
}

export interface VocabHighlightsResponse {
  items: Record<string, VocabHighlight>
}

export interface DeckSummary {
  id: number
  name: string
  is_public: boolean
  word_count?: number
}

export interface LookupSense {
  pos: string
  nl?: string
  zh?: string
  en: string
  article?: string
}

export interface LookupEntry {
  pos: string
  article?: string
  ipa?: string
  senses: string[]
}

export interface LookupConjugation {
  present_sg?: string
  past_sg?: string
  past_pl?: string
  past_part?: string
}

export interface LookupDegrees {
  comparative?: string
  superlative?: string
}

export interface LookupRelatedLemma {
  lemma: string
  pos: string
  article?: string | null
  separable?: 'sep' | 'insep' | string
  syllables?: string
  tag?: string
}

export interface LookupResult {
  query: string
  lemma: string
  in_words: boolean
  word_id?: number
  article?: string | null
  plural?: string | null
  ipa?: string | null
  pos?: string | null
  poses?: string[]
  syllables?: string | null
  senses?: LookupSense[]
  entries?: LookupEntry[]
  audio_url?: string | null
  alternatives?: string[]
  is_favorite?: boolean
  auxiliary?: string | null
  separable?: 'sep' | 'insep' | string | null
  conjugation?: LookupConjugation | null
  degrees?: LookupDegrees | null
  collocations?: string[] | null
  related_lemmas?: LookupRelatedLemma[] | null
}

export interface LookupAudioResult {
  lemma: string
  audio_url: string
  available: boolean
  cached: boolean
}

export interface PromoteContextSentence {
  nl: string
  en?: string
  source_title?: string
  source_url?: string
}

export interface PromoteWordRequest {
  lemma: string
  deck_id: number | null
  context_sentence?: PromoteContextSentence
}

export interface PromotedWord {
  id: number
  lemma: string
  article?: string | null
  ipa?: string | null
  pos?: string | null
  source: string
  en?: string | null
  zh?: string | null
}

export interface PromoteWordResponse {
  word: PromotedWord
  deck_id: number
  deck_name: string
  created: boolean
  added_to_deck: boolean
  saved_sentence?: {
    id: number
    nl: string
    source_type: string
    source_title?: string
    source_url?: string
  }
}

export interface CreateSentenceRequest {
  nl: string
  word_id?: number
  en?: string
  zh?: string
  source_type: 'studio'
  source_title?: string
  source_url?: string
  target_forms?: string[]
}

export interface SavedSentence {
  id: number
  nl: string
  en?: string
  zh?: string
  source_type?: string
  source_title?: string
  source_url?: string
}

export interface SavedWordItem {
  lemma: string
  syllables?: string | null
  article?: string | null
  pos?: string | null
  meaning: string
  sentence?: string
}

export type LocalBookKind = 'epub' | 'txt' | 'audio' | 'pdf'

export interface LocalBookChapter {
  id: string
  title: string
  paragraphs: string[]
}

export interface LocalBookRecord {
  key: string
  id: string
  userId: string
  kind: LocalBookKind
  title: string
  author?: string
  fileName?: string
  createdAt: string
  updatedAt: string
  chapters: LocalBookChapter[]
  chapterIndex: number
  bookmarks: number[]
  progressRatio: number
  audioBlob?: Blob
  audioMimeType?: string
  audioDurationSec?: number
  audioPositionSec?: number
  cues?: SubtitleCue[]
  pdfBlob?: Blob
}
