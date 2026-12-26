import { describe, expect, it } from 'vitest'
import {
  ALL_GRAMMAR_PACKS, checkTokenOrder, deterministicShuffleTokens,
  formatGrammarSentence, getGrammarPack,
} from './grammar'

function sortedCopy(values: readonly string[]): string[] {
  return [...values].sort()
}

describe('static Dutch grammar packs', () => {
  it('validates IDs, keys, transfer pairs and permutations', () => {
    const ids = new Set<string>()
    const keyCounts = new Map<string, number>()

    for (const pack of ALL_GRAMMAR_PACKS) {
      expect(pack.items.length).toBeGreaterThanOrEqual(8)
      for (const item of pack.items) {
        expect(item.id.length).toBeGreaterThan(0)
        expect(item.id.length).toBeLessThanOrEqual(128)
        expect(ids.has(item.id)).toBe(false)
        ids.add(item.id)

        expect(item.pack_id).toBe(pack.id)
        expect(item.target_key.startsWith('grammar:nl.')).toBe(true)
        expect(item.target_key.length).toBeLessThanOrEqual(160)
        expect(item.tokens.length).toBeGreaterThanOrEqual(3)
        expect(item.en.trim().length).toBeGreaterThan(0)
        expect(item.rule_hint.trim().length).toBeGreaterThan(0)

        for (const alt of item.accepted) {
          expect(sortedCopy(alt)).toEqual(sortedCopy(item.tokens))
        }

        keyCounts.set(item.target_key, (keyCounts.get(item.target_key) ?? 0) + 1)
      }
    }

    for (const [key, count] of keyCounts) {
      expect(count, `expected >= 2 items for ${key}`).toBeGreaterThanOrEqual(2)
    }
  })

  it('produces deterministic non-identity shuffles', () => {
    const v2 = getGrammarPack('v2')
    for (const item of v2.items) {
      const a = deterministicShuffleTokens(item.tokens, item.id)
      const b = deterministicShuffleTokens(item.tokens, item.id)
      expect(a).toEqual(b)
      expect([...a].sort((x, y) => x - y)).toEqual(item.tokens.map((_, i) => i))
      expect(a.every((idx, pos) => item.tokens[idx] === item.tokens[pos])).toBe(false)
    }
  })

  it('checks canonical and accepted orders and formats sentences cleanly', () => {
    const modal = getGrammarPack('separable').items.find(item => item.id === 'sep-mod-2')!
    expect(checkTokenOrder(['moeten', 'het formulier', 'nu', 'invullen'], modal)).toEqual({ correct: true })
    expect(checkTokenOrder(['moeten', 'nu', 'het formulier', 'invullen'], modal)).toEqual({ correct: true })
    expect(checkTokenOrder(['het formulier', 'moeten', 'nu', 'invullen'], modal)).toEqual({
      correct: false,
      errorCode: 'separable_order',
    })
    expect(formatGrammarSentence(modal.starts_with, modal.tokens, modal.punctuation))
      .toBe('We moeten het formulier nu invullen.')
  })
})
