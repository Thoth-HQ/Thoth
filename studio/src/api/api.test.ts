import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearToken,
  getPreferences,
  getToken,
  onUnauthorized,
  promoteWord,
  setToken,
} from './client.ts'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('studio api client', () => {
  beforeEach(() => {
    localStorage.clear()
    clearToken()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reuses thoth.token from localStorage for authenticated requests', async () => {
    localStorage.setItem('thoth.token', 'existing-jwt-token')
    expect(getToken()).toBe('existing-jwt-token')

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        language: 'en',
        auto_play: false,
        article_colors: true,
        syllable_breaks: true,
        review_batch_size: 20,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await getPreferences()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/preferences')
    expect((init.headers as Headers).get('Authorization')).toBe('Bearer existing-jwt-token')
  })

  it('notifies demo_session_reset on 401 and clears token once', async () => {
    setToken('demo-jwt')
    const reasons: string[] = []
    const unsubscribe = onUnauthorized(reason => reasons.push(reason))

    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ error: 'demo_session_reset' }, 401))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getPreferences()).rejects.toThrow('demo_session_reset')
    expect(getToken()).toBeNull()
    expect(reasons).toEqual(['demo_session_reset'])
    unsubscribe()
  })

  it('sends expected promote payload with Idempotency-Key', async () => {
    setToken('user-jwt')
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        {
          word: {
            id: 99,
            lemma: 'maatregel',
            article: 'de',
            ipa: '/ˈmaːt.reː.ɣəl/',
            pos: 'noun',
            source: 'promoted',
            en: 'measure',
            zh: '措施',
          },
          deck_id: 7,
          deck_name: 'Studio',
          created: true,
          added_to_deck: true,
        },
        201,
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await promoteWord({
      lemma: 'maatregel',
      deck_id: null,
      context_sentence: {
        nl: 'De regering neemt nieuwe maatregelen.',
        source_title: 'Kabinet neemt maatregelen',
        source_url: 'https://nos.nl/artikel/123',
      },
    })

    expect(res.word.lemma).toBe('maatregel')
    expect(res.deck_name).toBe('Studio')
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/words/promote')
    expect(init.method).toBe('POST')
    expect((init.headers as Headers).get('Idempotency-Key')).toBeTruthy()
    expect(JSON.parse(String(init.body))).toEqual({
      lemma: 'maatregel',
      deck_id: null,
      context_sentence: {
        nl: 'De regering neemt nieuwe maatregelen.',
        source_title: 'Kabinet neemt maatregelen',
        source_url: 'https://nos.nl/artikel/123',
      },
    })
  })
})
