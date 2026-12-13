import { expect, it } from 'vitest'
import { tokenizeDutchSentence as tokenize } from './tokenize'

it.each([
  ["'t is 's morgens z'n, m'n en d'r.", ["'t", 'is', "'s", 'morgens', "z'n", "m'n", 'en', "d'r"]],
  ['“Één auto-ongeluk!” Ideeën?', ['Één', 'auto-ongeluk', 'Ideeën']],
  ["'Hallo,' zei hij: o.a., a.u.b.!", ['Hallo', 'zei', 'hij', 'o.a.', 'a.u.b.']],
  ['  …?\t\n', []],
  ['', []],
] as const)('preserves the surface text and lookup boundaries of %s', (sentence, words) => {
  const tokens = tokenize(sentence, [])
  expect(tokens.map(t => t.text).join('')).toBe(sentence)
  expect(tokens.map(t => t.lookupToken).filter(Boolean)).toEqual(words)
  expect(tokens.some(t => t.highlighted)).toBe(false)
})

it.each([
  ['Ik bel je morgen op.', ['BEL', 'op'], ['bel', 'op']],
  ['Bel, bellen, bel!', ['bel'], ['Bel', 'bel']],
  ['Op tijd, op weg en op   tijd.', ['op tijd'], ['Op', 'tijd', 'op', 'tijd']],
  ['Op, tijd!', ['op tijd'], []],
  ['’t is één.', ["\'t", 'één'], ['’t', 'één']],
  ['O.a. m’n fiets.', ['o.a.', "m\'n"], ['O.a.', 'm’n']],
] as [string, string[], string[]][])('highlights complete forms in %s', (sentence, forms, expected) => {
  expect(tokenize(sentence, forms).filter(t => t.highlighted).map(t => t.lookupToken)).toEqual(expected)
})
