export interface HealthResponse {
  status: string
  db: string
  allow_registration: boolean
  demo_enabled?: boolean
}

export interface User {
  id: number
  email: string
  display_name: string
  role: string
  created_at: string
  is_demo?: boolean
}

export interface AuthResult {
  token: string
  user: User
}

export interface DemoAuthResult extends AuthResult {
  reset: boolean
}

export type DeckLevel = 'a0' | 'a1' | 'a2' | 'b1' | 'b2' | 'c1' | 'c2' | 'a0-a1' | 'b1-b2' | 'c1-c2' | 'mixed'
export type DeckSourceType = 'anki' | 'csv' | 'curated' | 'user'

export interface ActiveDeck {
  id: number
  slug: string
  name: string
  series?: string
  level?: DeckLevel
  is_public?: boolean
  content_version?: number
  daily_new_limit: number
  daily_review_limit: number
  hide_article_before_answer: boolean
}

export interface DeckSummary extends ActiveDeck {
  in_shelf?: boolean
  source_type?: DeckSourceType
  description: string
  total_words: number
  learned_words: number
  mastered_words: number
  is_active: boolean
}

export interface CreateDeckInput {
  name: string
  description?: string
  level?: DeckLevel
}

export interface DeckWordResult {
  deck_id: number
  word_id: number
  content_version: number
}

export interface PackInfo {
  deck_id: number
  slug: string
  name: string
  series: string
  level: DeckLevel
  is_public: boolean
  content_version: number
  word_count: number
  pack_url: string
  sha256?: string
  bytes?: number
}

export interface PacksManifest {
  packs: PackInfo[]
}

export interface DeckPack {
  schema_version: number
  deck_id: number
  slug: string
  content_version: number
  word_ids: number[]
  sections: Record<string, string>
  words: LexicalWord[]
}

export type DeckSettingsPatch = Partial<Pick<DeckSummary,
  'daily_new_limit' | 'daily_review_limit' | 'hide_article_before_answer' | 'is_active'
>>

export type ReviewBatchSize = 0 | 10 | 20 | 50
export type ReviewMode = 'due' | 'weak'

export interface ServerPreferences {
  auto_play: 'all' | 'off'
  article_colors: boolean
  syllable_breaks: boolean
  review_batch_size: ReviewBatchSize
}

export type PreferencesPatch = Partial<ServerPreferences>

export interface HomeSummary {
  preferences?: ServerPreferences
  active_deck: ActiveDeck
  learn_remaining: number
  review_due: number
  today_learned: number
  today_reviewed: number
  checked_in_today: boolean
  streak_days: number
}

export interface Conjugations {
  is_separable: boolean
  auxiliary: 'hebben' | 'zijn' | 'hebben/zijn'
  present_sg: string
  past_sg: string
  past_pl: string
  past_participle: string
}

export interface WordSense {
  pos: string
  nl: string
  en: string
  article?: string | null
  is_reflexive?: boolean
}

export interface WordExample {
  id: number
  nl: string
  target_forms: string[]
  en: string
  audio_url: string | null
}

export interface Collocation {
  phrase: string
  en: string
}

export interface Derivative {
  word: string
  pos: string
  en: string
}

export interface Morphology {
  parts: { piece: string; type: string; meaning: string }[]
  summary: string
}

export interface Synonym extends Derivative {
  nuance: string
}

export type WordStatus = 'new' | 'learned' | 'mastered'

export interface LexicalWord {
  id: number
  lemma: string
  syllables: string | null
  variants: string[]
  is_reflexive: boolean
  ipa: string | null
  pos: string
  poses: string[]
  article: string | null
  plural: string | null
  conjugations: Conjugations | null
  senses: WordSense[]
  examples: WordExample[]
  collocations: Collocation[] | null
  derivatives: Derivative[] | null
  morphology: Morphology | null
  synonyms: Synonym[] | null
  audio_word_url: string | null
}

export interface Word extends LexicalWord {
  status: WordStatus
  is_favorite: boolean
  due_at: string | null
  reps: number
  lapses: number
}

export interface Choice {
  word_id: number
  pos: string
  en: string
}

export interface LearnItem {
  word: Word
  choices: Choice[]
}

export interface LearnSessionResult {
  deck: ActiveDeck
  hide_article_before_answer: boolean
  daily_new_limit: number
  today_learned: number
  items: LearnItem[]
}

interface ProgressResult {
  sync_seq?: number
  word_id: number
  status: WordStatus
  due_at: string
  reps: number
  lapses: number
}

export interface ProgressItem {
  word_id: number
  status: WordStatus
  is_favorite: boolean
  due_at: string | null
  reps: number
  lapses: number
  consecutive_lapses: number
  sync_seq: number
  updated_at: string
}

export interface PullResult {
  items: ProgressItem[]
  next_seq: number
  has_more: boolean
  server_time: string
}

export interface GraduateResult extends ProgressResult {
  already_graduated: boolean
}

export interface IntervalPreview {
  due_at: string
  interval_seconds: number
  label: string
}

export type ReviewRating = 'good' | 'hard' | 'again'
export type IntervalsPreview = Record<ReviewRating, IntervalPreview>
export type ReviewIntervals = IntervalsPreview

export interface ReviewQueueItem {
  word_id: number
  intervals: IntervalsPreview
}

export interface ReviewQueueResult {
  daily_review_limit: number
  today_reviewed: number
  items: ReviewQueueItem[]
}

export interface ReviewItem {
  word: Word
  intervals: IntervalsPreview
}

export interface ReviewSessionResult {
  daily_review_limit: number
  today_reviewed: number
  items: ReviewItem[]
}

export interface ReviewResult extends ProgressResult {
  consecutive_lapses?: number
  already_reviewed: boolean
  intervals?: ReviewIntervals
}

export type WordListFilter = 'favorites' | 'mastered' | 'learned' | 'weak'

interface Page<T> {
  items: T[]
  total: number
  page: number
  limit: number
}

export type WordListResult = Page<Word>

export interface WordNote {
  word_id: number
  note: string
  updated_at: string | null
}

export interface WordNoteItem extends WordNote {
  lemma: string
  article: string | null
  en: string
  audio_word_url: string | null
  updated_at: string
}

export type WordNoteListResult = Page<WordNoteItem>

export type CorpusRegister = 'all' | 'spoken' | 'formal' | 'neutral'

export interface CorpusSentence {
  id: number
  nl: string
  en: string
  register: 'spoken' | 'formal' | 'neutral'
  word_count: number
  highlights: string[]
}

export interface CorpusSearchResult {
  query: string
  items: CorpusSentence[]
  has_more: boolean
}

export interface WordExamplesResult {
  word_id: number
  lemma: string
  items: CorpusSentence[]
  has_more: boolean
}

export interface CorpusQueryOptions {
  register?: CorpusRegister
  limit?: number
  offset?: number
}

export type SentenceSourceType = 'word_example' | 'corpus' | 'manual'

export interface SavedSentence {
  id: number
  word_id: number | null
  nl: string
  en: string
  audio_url: string | null
  source_type: SentenceSourceType
  target_forms?: string[]
  created_at: string
}

export type SavedSentenceListResult = Page<SavedSentence>

export interface CreateSentenceInput {
  word_id?: number | null
  nl: string
  en?: string
  audio_url?: string | null
  source_type?: SentenceSourceType
  target_forms?: string[]
}

export interface ArticlePracticeItem {
  word_id: number
  lemma: string
  syllables: string | null
  article: 'de' | 'het'
  en: string
  audio_word_url: string | null
}

export interface ArticlePracticeResult {
  items: ArticlePracticeItem[]
}

export interface SpellingPracticeItem {
  word_id: number
  lemma: string
  variants: string[]
  syllables: string | null
  article: string | null
  pos: string
  en: string
  audio_word_url: string
}

export interface SpellingPracticeResult {
  items: SpellingPracticeItem[]
}

export interface SprintFinishInput {
  total: number
  correct: number
  duration_ms: number
}

export interface SprintFinishResult {
  recorded: boolean
  study_seconds: number
  already_recorded: boolean
}

export interface WordFlagsPatch {
  is_favorite?: boolean
  mastered?: boolean
}

export interface WordFlagsResult {
  sync_seq?: number
  word_id: number
  status: WordStatus
  is_favorite: boolean
}

export interface Checkin {
  study_seconds?: number
  date: string
  learned_count: number
  reviewed_count: number
}

export interface Totals {
  weak?: number
  notes?: number
  sentences?: number
  mistakes?: number
  today_study_seconds?: number
  learned: number
  mastered: number
  favorites: number
}

export interface StatsResult {
  preferences?: ServerPreferences
  checkins: Checkin[]
  streak_days: number
  totals: Totals
  decks: DeckSummary[]
}

export interface DictPOSEntry {
  pos: string
  article: string | null
  ipa: string | null
  senses: string[]
}

export interface LookupResult {
  is_favorite?: boolean
  query: string
  lemma: string
  in_words: boolean
  word_id?: number
  article?: string
  plural?: string
  ipa?: string
  pos?: string
  poses?: string[]
  senses?: WordSense[]
  entries?: DictPOSEntry[]
  audio_url?: string
  alternatives?: string[]
}

export interface LookupAudioResult {
  lemma: string
  audio_url: string
  available: boolean
  cached: boolean
}

export interface VerbPracticeItem {
  word_id: number
  lemma: string
  syllables: string | null
  is_reflexive: boolean
  en: string
  audio_word_url: string | null
  conjugations: Conjugations
}

export interface VerbPracticeResult {
  items: VerbPracticeItem[]
}

export interface DictionarySearchItem {
  lemma: string
  in_words: boolean
  word_id?: number
  article?: string
  pos?: string
  en: string
  matched_form?: string
}

export interface DictionarySearchResult {
  query: string
  items: DictionarySearchItem[]
}

export type ExportScope = 'all' | 'favorites' | 'learned' | 'weak' | 'mastered' | 'notes' | 'sentences'
export type ExportFormat = 'markdown' | 'csv' | 'anki-tsv'

export interface ExportNote {
  word_id: number
  lemma: string
  article: string | null
  en: string
  note: string
  updated_at: string
}

export interface ExportWord extends ExportNote {
  pos: string | null
  plural: string | null
  nl: string
  example_nl: string
  example_en: string
  status: WordStatus
  is_favorite: boolean
  reps: number
  lapses: number
  consecutive_lapses: number
}

export type ExportSentence = Omit<SavedSentence, 'audio_url'>

export interface ExportResult {
  truncated?: boolean
  exported_at: string
  scope: ExportScope
  words: ExportWord[]
  notes: ExportNote[]
  sentences: ExportSentence[]
}

export type CaptureCategory = 'packaging' | 'street_sign' | 'menu' | 'document' | 'other'

export type CaptureCapabilities = {
  vision_enabled: boolean
  daily_limit: number
  remaining_today: number
}

export type CaptureSummary = {
  id: number
  category: CaptureCategory
  excerpt: string
  word_count: number
  added_count: number
  enhanced: boolean
  image_url: string
  created_at: string
}

export type CaptureWord = {
  lemma: string
  in_words: boolean
  word_id: number | null
  article: string | null
  pos: string | null
  en: string
  surface_form: string
  context_sentence: string
  status: WordStatus
  added_deck_id: number | null
}

export type CaptureDetail = {
  id: number
  category: CaptureCategory
  extracted_text: string
  context: string
  enhanced: boolean
  image_url: string
  created_at: string
  updated_at: string
  words: CaptureWord[]
}

export type CaptureListResult = {
  items: CaptureSummary[]
  total: number
  page: number
  limit: number
}

export type CaptureCommitResult = {
  deck_id: number
  deck_name: string
  added_count: number
  content_version: number
  capture: CaptureDetail
}

export type WordPhotoAnchor = {
  capture_id: number
  category: CaptureCategory
  surface_form: string
  context_sentence: string
  image_url: string
  created_at: string
}

export type WordCapturesResult = {
  items: WordPhotoAnchor[]
}

export type PracticeTargetKind = 'word' | 'form' | 'phrase' | 'grammar'
export type PracticeSkill = 'article' | 'spelling' | 'conjugation' | 'cloze' | 'word_order' | 'listening'
export type PracticeExerciseType = 'choice' | 'typing' | 'cloze' | 'token_order'
export type MistakeState = 'open' | 'clearing' | 'resolved' | 'dismissed'

export interface PracticeAttemptInput {
  target_kind: PracticeTargetKind
  target_key: string
  word_id?: number | null
  skill: PracticeSkill
  exercise_type: PracticeExerciseType
  prompt_hash: string
  correct: boolean
  hint_used?: boolean
  error_code?: string
  duration_ms?: number
  sample_prompt?: Record<string, unknown>
}

export interface PracticeAttemptResult {
  recorded: boolean
  already_recorded: boolean
  target_id: number
  skill: PracticeSkill
  mistake_state: MistakeState | ''
}

export interface AlternateExample {
  nl: string
  en: string
  target_forms: string[]
  audio_url: string | null
  prompt_hash: string
}

export interface MistakeItem {
  target_id: number
  target_kind: PracticeTargetKind
  target_key: string
  skill: PracticeSkill
  word_id: number | null
  lemma: string
  article: string | null
  en: string
  audio_word_url: string | null
  state: 'open' | 'clearing'
  last_error_code: string
  last_prompt_hash: string
  sample_prompt: Record<string, unknown>
  lapse_count: number
  updated_at: string
  alternate_examples: AlternateExample[]
}

export interface MistakeListResult {
  items: MistakeItem[]
  total: number
}

export interface DismissMistakeResult {
  target_id: number
  skill: PracticeSkill
  state: 'dismissed'
}

export interface ClozeBlank {
  start: number
  end: number
  answer: string
  kind: 'target' | 'stem' | 'particle' | string
}

export interface ClozeItem {
  source_type: 'sentence' | 'capture'
  source_id: number
  word_id: number | null
  target_kind: PracticeTargetKind
  target_key: string
  lemma: string
  article: string | null
  en: string
  nl: string
  blanks: ClozeBlank[]
  audio_url: string | null
  prompt_hash: string
  degraded_single_blank: boolean
}

export interface ClozePracticeResult {
  items: ClozeItem[]
}

export type ClozeSource = 'all' | 'sentences' | 'captures'

export interface ClozeQueryOptions {
  source?: ClozeSource
  limit?: number
  sentence_id?: number
  capture_id?: number
  word_id?: number
}
