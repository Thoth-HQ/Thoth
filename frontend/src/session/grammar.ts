import separableData from '../content/grammar/separable.json'
import v2Data from '../content/grammar/v2.json'

export type GrammarPackId = 'v2' | 'separable'
export type GrammarErrorCode = 'v2_order' | 'subordinate_order' | 'separable_order'

export interface GrammarTokenOrderItem {
  id: string
  pack_id: GrammarPackId
  target_key: string
  rule_label: string
  en: string
  starts_with?: string
  tokens: string[]
  accepted: string[][]
  punctuation: string
  rule_hint: string
  error_code: GrammarErrorCode
}

export interface GrammarPack {
  id: GrammarPackId
  title: string
  items: GrammarTokenOrderItem[]
}

export const ALL_GRAMMAR_PACKS: readonly GrammarPack[] = [
  v2Data as GrammarPack,
  separableData as GrammarPack,
]

export function getGrammarPack(id: GrammarPackId): GrammarPack {
  return id === 'separable' ? (separableData as GrammarPack) : (v2Data as GrammarPack)
}

export function findGrammarItem(targetKey: string, excludePromptHash?: string): GrammarTokenOrderItem | null {
  const matches = ALL_GRAMMAR_PACKS.flatMap(pack => pack.items).filter(item => item.target_key === targetKey)
  if (!matches.length) return null
  if (excludePromptHash) {
    const alternate = matches.find(item => item.id !== excludePromptHash)
    if (alternate) return alternate
  }
  return matches[0]
}

function hashSeed(seed: string): number {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function nextRandom(state: { value: number }): number {
  state.value = (state.value + 0x6d2b79f5) | 0
  let t = Math.imul(state.value ^ (state.value >>> 15), 1 | state.value)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

export function deterministicShuffleTokens(tokens: readonly string[], seed: string): number[] {
  const order = tokens.map((_, i) => i)
  if (order.length <= 1) return order
  const state = { value: hashSeed(seed) }
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(nextRandom(state) * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  const isIdentity = order.every((idx, pos) => idx === pos)
  const sameText = order.every((idx, pos) => tokens[idx] === tokens[pos])
  if (isIdentity || sameText) {
    const swapIdx = order.findIndex((idx, pos) => tokens[idx] !== tokens[0] && pos > 0)
    if (swapIdx > 0) {
      ;[order[0], order[swapIdx]] = [order[swapIdx], order[0]]
    } else if (isIdentity) {
      ;[order[0], order[1]] = [order[1], order[0]]
    }
  }
  return order
}

export function formatGrammarSentence(
  startsWith: string | undefined,
  tokens: readonly string[],
  punctuation: string,
): string {
  const parts = [startsWith?.trim(), ...tokens.map(token => token.trim())].filter(Boolean)
  return parts.join(' ') + punctuation
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function checkTokenOrder(
  selectedTokens: readonly string[],
  item: Pick<GrammarTokenOrderItem, 'tokens' | 'accepted' | 'error_code'>,
): { correct: boolean; errorCode?: string } {
  const validTargets = [item.tokens, ...item.accepted]
  if (validTargets.some(target => arraysEqual(selectedTokens, target))) {
    return { correct: true }
  }
  return { correct: false, errorCode: item.error_code }
}

export function longestValidPrefixLength(
  selectedTokens: readonly string[],
  item: Pick<GrammarTokenOrderItem, 'tokens' | 'accepted'>,
): { target: readonly string[]; prefixLength: number } {
  const candidates = [item.tokens, ...item.accepted]
  let bestTarget: readonly string[] = item.tokens
  let bestLen = -1
  for (const candidate of candidates) {
    let len = 0
    while (len < selectedTokens.length && len < candidate.length && selectedTokens[len] === candidate[len]) {
      len++
    }
    if (len > bestLen) {
      bestLen = len
      bestTarget = candidate
    }
  }
  return { target: bestTarget, prefixLength: Math.max(0, bestLen) }
}
