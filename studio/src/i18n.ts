import type { Language, LookupResult } from './types.ts'

const MESSAGES = {
  en: {
    news: 'News',
    watch: 'Watch',
    books: 'Books',
    pasteUrl: 'Paste URL',
    hoverGloss: 'Hover gloss',
    app: 'Back to Thoth',
    open: 'Open',
    cancel: 'Cancel',
    search: 'Filter...',
    filterEpisodes: 'Filter episodes...',
    filterBooks: 'Filter books...',
    all: 'All',
    unread: 'Unread',
    done: 'Done',
    markDone: 'Mark done',
    playAudio: 'Play audio',
    pauseAudio: 'Pause audio',
    deck: 'Deck',
    includeSentence: 'Save word with sentence',
    addWord: 'Add to deck',
    inDeck: 'In deck',
    adding: 'Adding...',
    listen: 'Listen',
    save: 'Save',
    saved: 'Saved',
    inspectTab: 'Inspect',
    savedTab: 'Saved',
    noSavedWords: 'No saved words yet',
    detail: 'Detail',
    conjugation: 'Conjugation',
    contextSentence: 'Context Sentence',
    plural: 'Plural',
    noun: 'noun',
    verb: 'verb',
    adj: 'adj.',
    adjective: 'adj.',
    adv: 'adv.',
    adverb: 'adv.',
    prep: 'prep.',
    preposition: 'prep.',
    pron: 'pron.',
    pronoun: 'pron.',
    conj: 'conj.',
    conjunction: 'conj.',
    num: 'num.',
    interj: 'interj.',
    article: 'art.',
    sepTag: 'sep.',
    insepTag: 'insep.',
    presentSg: 'present',
    pastSg: 'past sg.',
    pastPl: 'past pl.',
    pastPart: 'past part.',
    positive: 'Positive',
    comparative: 'Comparative',
    superlative: 'Superlative',
    collocations: 'Collocations',
    alternatives: 'Also',
    loadMore: 'Load more',
    loading: 'Loading...',
    noItems: 'No items found',
    selectItem: 'Select an item to start reading',
    selectWord: 'Click any Dutch word to inspect',
    noDefinition: 'No definition found',
    sectionAll: 'All sections',
    channelAll: 'All channels',
    monthAll: 'All months',
    unsaved: 'Unsaved',
    toggleList: 'Toggle list',
    backToList: 'Back',
    pasteSubtitles: 'CC',
    applySubtitles: 'Apply',
    subtitlesPlaceholder: 'Paste .vtt or .srt subtitles here...',
    noTranscript: 'Captions unavailable for this episode',
    openOnYoutube: 'YT',
    localVideo: 'Local',
    useYoutube: 'Use YT',
    autoPause: 'Auto-pause',
    embedBlocked: 'Owner disabled embedding on external sites',
    webFullscreen: 'Web fullscreen',
    exitFullscreen: 'Exit fullscreen',
    theaterMode: 'Widescreen',
    signInTitle: 'Sign in to Thoth Studio',
    email: 'Email',
    password: 'Password',
    signIn: 'Sign in',
    signingIn: 'Signing in...',
    tryDemo: 'Try Demo',
    invalidCredentials: 'Invalid email or password',
    urlPlaceholder: 'https://nos.nl/artikel/...',
    youtubeUrlPlaceholder: 'https://youtube.com/watch?v=...',
    urlError: 'Enter a valid URL',
    promoteError: 'Could not add word to deck',
    saveSentenceError: 'Could not save sentence',
    loadError: 'Could not load content',
    retry: 'Retry',
    excerptListen: 'Listen',
    excerptSave: 'Save',
    selectSentence: 'Select sentence',
    importBook: 'Import',
    chooseFile: 'Choose File',
    pasteText: 'Paste Text',
    pasteTextPlaceholder: 'Paste Dutch prose here...',
    titlePlaceholder: 'Title (optional)',
    importSubmit: 'Open in reader',
    chooseFileHint: 'Supports .epub (DRM-free), .txt, .srt, .vtt, .mp3, .m4a, .pdf',
    drmNotice: 'DRM-free files only. DRM-protected ebooks (such as Kindle) cannot be imported.',
    drmError: 'This EPUB is DRM-protected and cannot be imported. Please use a DRM-free edition.',
    quotaError: 'Browser storage is full. Remove an item from your shelf and try again.',
    importError: 'Could not import this file.',
    noBooks: 'No books on your shelf yet',
    deleteBook: 'Delete',
    toc: 'TOC',
    bookmark: 'Bookmark',
    bookmarked: 'Bookmarked',
    chapterShort: 'Ch.',
    attachCaptions: 'CC',
    noAudioCaptions: 'No transcript loaded. Use CC to attach .srt or .vtt.',
    pdfNotice: 'PDF saved locally. Use Paste Text for click-to-lookup reading.',
    close: 'Close',
    loginGlossMeaning: 'language',
  },
  zh: {
    news: '新闻',
    watch: '精听',
    books: '书架',
    pasteUrl: '粘贴链接',
    hoverGloss: '悬停释义',
    app: '返回 Thoth',
    open: '打开',
    cancel: '取消',
    search: '筛选...',
    filterEpisodes: '筛选视频...',
    filterBooks: '筛选书籍...',
    all: '全部',
    unread: '未读',
    done: '已读',
    markDone: '标记已读',
    playAudio: '朗读',
    pauseAudio: '暂停',
    deck: '词书',
    includeSentence: '保存单词与原句',
    addWord: '加入词书',
    inDeck: '已在词书',
    adding: '添加中...',
    listen: '朗读',
    save: '收藏',
    saved: '已存',
    inspectTab: '查词',
    savedTab: '已存',
    noSavedWords: '暂无已存单词',
    detail: '详情',
    conjugation: '变位',
    contextSentence: '原句语境',
    plural: '复数',
    noun: 'noun',
    verb: 'verb',
    adj: 'adj.',
    adjective: 'adj.',
    adv: 'adv.',
    adverb: 'adv.',
    prep: 'prep.',
    preposition: 'prep.',
    pron: 'pron.',
    pronoun: 'pron.',
    conj: 'conj.',
    conjunction: 'conj.',
    num: 'num.',
    interj: 'interj.',
    article: 'art.',
    sepTag: 'sep.',
    insepTag: 'insep.',
    presentSg: '现在式',
    pastSg: '过去式单数',
    pastPl: '过去式复数',
    pastPart: '过去分词',
    positive: '原级',
    comparative: '比较级',
    superlative: '最高级',
    collocations: '常用搭配',
    alternatives: 'Also',
    loadMore: '加载更多',
    loading: '加载中...',
    noItems: '暂无内容',
    selectItem: '选择一篇内容开始阅读',
    selectWord: '点击任意荷兰语单词查看释义',
    noDefinition: '未找到释义',
    sectionAll: '全部栏目',
    channelAll: '全部频道',
    monthAll: '全部月份',
    unsaved: '未保存',
    toggleList: '切换列表',
    backToList: '返回',
    pasteSubtitles: 'CC',
    applySubtitles: '应用',
    subtitlesPlaceholder: '粘贴 .vtt 或 .srt 字幕...',
    noTranscript: '本集暂无官方字幕',
    openOnYoutube: 'YT',
    localVideo: '本地',
    useYoutube: '切回 YT',
    autoPause: '句末暂停',
    embedBlocked: '版权方已禁止站外嵌入播放',
    webFullscreen: '网页全屏',
    exitFullscreen: '退出全屏',
    theaterMode: '宽屏模式',
    signInTitle: '登录 Thoth Studio',
    email: '邮箱',
    password: '密码',
    signIn: '登录',
    signingIn: '登录中...',
    tryDemo: '体验演示',
    invalidCredentials: '邮箱或密码错误',
    urlPlaceholder: 'https://nos.nl/artikel/...',
    youtubeUrlPlaceholder: 'https://youtube.com/watch?v=...',
    urlError: '请输入有效的链接',
    promoteError: '加入词书失败',
    saveSentenceError: '收藏原句失败',
    loadError: '加载失败',
    retry: '重试',
    excerptListen: '朗读',
    excerptSave: '收藏',
    selectSentence: '选中整句',
    importBook: '导入',
    chooseFile: '选择文件',
    pasteText: '粘贴文本',
    pasteTextPlaceholder: '在此粘贴荷兰语文本...',
    titlePlaceholder: '标题（可选）',
    importSubmit: '开始阅读',
    chooseFileHint: '支持 .epub（无 DRM）、.txt、.srt、.vtt、.mp3、.m4a、.pdf',
    drmNotice: '仅支持无 DRM 文件。受 DRM 保护的电子书（如 Kindle）无法导入。',
    drmError: '此 EPUB 受 DRM 保护，无法导入，请使用无 DRM 版本。',
    quotaError: '浏览器存储空间已满，请先删除书架中的项目后重试。',
    importError: '无法导入此文件。',
    noBooks: '书架暂无本地书籍',
    deleteBook: '删除',
    toc: '目录',
    bookmark: '书签',
    bookmarked: '已加书签',
    chapterShort: '第',
    attachCaptions: 'CC',
    noAudioCaptions: '未加载字幕，点击 CC 导入 .srt 或 .vtt。',
    pdfNotice: 'PDF 已本地保存；如需点击查词请使用粘贴文本。',
    close: '关闭',
    loginGlossMeaning: '语言',
  },
} as const

export type MessageKey = keyof typeof MESSAGES.en

export function t(lang: Language, key: MessageKey): string {
  return MESSAGES[lang][key] ?? MESSAGES.en[key]
}

const CHANNEL_LABELS: Record<string, string> = {
  binnenland: 'Binnenland',
  buitenland: 'Buitenland',
  politiek: 'Politiek',
  economie: 'Economie',
  tech: 'Tech',
  weer: 'Weer',
  sport: 'Sport',
  cultuur: 'Cultuur',
  makkelijke_taal: 'Makkelijke Taal',
  nos_mt: 'Makkelijke Taal',
  jeugdjournaal: 'NOS Jeugdjournaal',
  bart_de_pau: 'Bart de Pau',
  dutchies_to_be: 'Dutchies to be',
  unsaved: 'Unsaved',
}

export const NEWS_CHANNELS = [
  { value: '', label: '' },
  { value: 'binnenland', label: 'Binnenland' },
  { value: 'buitenland', label: 'Buitenland' },
  { value: 'politiek', label: 'Politiek' },
  { value: 'economie', label: 'Economie' },
  { value: 'tech', label: 'Tech' },
] as const

export const WATCH_CHANNELS = [
  { value: '', label: '' },
  { value: 'nos_mt', label: 'Makkelijke Taal' },
  { value: 'jeugdjournaal', label: 'NOS Jeugdjournaal' },
  { value: 'bart_de_pau', label: 'Bart de Pau' },
  { value: 'dutchies_to_be', label: 'Dutchies to be' },
  { value: 'Unsaved', label: 'Unsaved' },
] as const

export function formatChannel(channel: string, source?: string): string {
  const key = channel.trim().toLowerCase()
  if (CHANNEL_LABELS[key]) return CHANNEL_LABELS[key]
  if (source === 'nos_mt') return 'Makkelijke Taal'
  if (!key) return 'NOS'
  return key.charAt(0).toUpperCase() + key.slice(1)
}

export function formatArticleChannel(channel: string, source?: string): string {
  const label = formatChannel(channel, source)
  if (source === 'nos_mt') return label
  return label.startsWith('NOS') ? label : `NOS ${label}`
}

export function formatDate(iso: string, lang: Language): string {
  if (!iso) return ''
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso.slice(0, 10)
  try {
    return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-GB', {
      day: 'numeric',
      month: 'short',
    }).format(parsed)
  } catch {
    return iso.slice(0, 10)
  }
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.floor(seconds)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function formatTimestamp(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function formatPos(lang: Language, pos: string | null | undefined): string {
  if (!pos) return ''
  const key = pos.trim().toLowerCase()
  if (key in MESSAGES.en) {
    return t(lang, key as MessageKey)
  }
  return pos
}

export function pickMeaning(lookup: LookupResult | null, lang: Language): string {
  if (!lookup) return ''
  if (lookup.senses && lookup.senses.length > 0) {
    const parts: string[] = []
    for (const sense of lookup.senses.slice(0, 3)) {
      const zh = sense.zh?.trim()
      const en = sense.en?.trim()
      const chosen = lang === 'zh' ? (zh || en) : en
      if (chosen && !parts.includes(chosen)) parts.push(chosen)
    }
    if (parts.length > 0) return parts.join('; ')
  }
  if (lookup.entries && lookup.entries.length > 0) {
    const first = lookup.entries[0]
    if (first.senses && first.senses.length > 0) {
      return first.senses.slice(0, 3).join('; ')
    }
  }
  return ''
}

export function getRecentMonths(count = 12): string[] {
  const now = new Date()
  const months: string[] = []
  for (let i = 0; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    months.push(`${y}-${m}`)
  }
  return months
}
