import { describe, expect, it } from 'vitest'
import {
  ALL_GRAMMAR_PACKS, checkTokenOrder, deterministicShuffleTokens,
  findGrammarItem, formatGrammarSentence, getGrammarPack,
} from './grammar'
import { buildGrammarAttempt } from './practice'

function sortedCopy(values: readonly string[]): string[] {
  return [...values].sort()
}

describe('static Dutch grammar packs', () => {
  it('validates IDs, keys, transfer pairs, permutations, and sample_prompt sizes', () => {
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

        const attempt = buildGrammarAttempt(item, { correct: false, hintUsed: false, revealed: false })
        const sampleBytes = new TextEncoder().encode(JSON.stringify(attempt.sample_prompt)).length
        expect(sampleBytes).toBeLessThanOrEqual(4096)

        keyCounts.set(item.target_key, (keyCounts.get(item.target_key) ?? 0) + 1)
      }
    }

    for (const [key, count] of keyCounts) {
      expect(count, `expected >= 2 items for ${key}`).toBeGreaterThanOrEqual(2)
    }
  })

  it('produces deterministic non-identity shuffles and finds alternate transfer items', () => {
    const v2 = getGrammarPack('v2')
    for (const item of v2.items) {
      const a = deterministicShuffleTokens(item.tokens, item.id)
      const b = deterministicShuffleTokens(item.tokens, item.id)
      expect(a).toEqual(b)
      expect([...a].sort((x, y) => x - y)).toEqual(item.tokens.map((_, i) => i))
      expect(a.every((idx, pos) => item.tokens[idx] === item.tokens[pos])).toBe(false)
    }

    const first = v2.items[0]
    const alternate = findGrammarItem(first.target_key, first.id)
    expect(alternate).not.toBeNull()
    expect(alternate?.id).not.toBe(first.id)
    expect(alternate?.target_key).toBe(first.target_key)
    expect(findGrammarItem('grammar:nl.missing')).toBeNull()
  })

  it('checks canonical and accepted orders and formats sentences cleanly', () => {
    const modal = findGrammarItem('grammar:nl.separable.modal', 'sep-mod-1')!
    expect(modal.id).toBe('sep-mod-2')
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
