import { expect, test, type Page } from '@playwright/test'

function watchErrors(page: Page) {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  const serverErrors: string[] = []

  page.on('pageerror', error => {
    pageErrors.push(error.message)
  })
  page.on('response', response => {
    if (response.status() >= 500) {
      serverErrors.push(`${response.status()} ${response.url()}`)
    }
  })
  page.on('console', msg => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    const url = msg.location().url
    if (url.includes('/audio/') && text.includes('404')) return
    consoleErrors.push(`${text}${url ? ` (${url})` : ''}`)
  })

  return {
    assertClean() {
      expect(pageErrors, 'uncaught page errors').toEqual([])
      expect(serverErrors, 'HTTP 5xx responses').toEqual([])
      expect(consoleErrors, 'console errors').toEqual([])
    },
  }
}

const sharedStudioEmail = `e2e-studio-${Date.now()}@example.invalid`

test('desktop user reads Studio News, promotes a dictionary word, switches Watch & Books, and toggles language', async ({ page }) => {
  const errors = watchErrors(page)
  await page.setViewportSize({ width: 1440, height: 900 })

  await page.goto('/login')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByLabel('Email').fill(sharedStudioEmail)
  await page.getByLabel(/Name/).fill('Studio User')
  await page.getByLabel('Password').fill('StrongPass123!')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'Check in' })).toBeVisible()

  await page.context().route(/\/api\/studio\/items\/\d+\/content$/, async route => {
    const reqUrl = new URL(route.request().url())
    const id = Number(reqUrl.pathname.split('/')[4])
    const isWatch = page.url().includes('mode=watch')
    if (isWatch) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          item: {
            id,
            source: 'nos_mt',
            external_id: 'E2EytVid123',
            channel: 'nos_mt',
            title: 'E2E Journaal in Makkelijke Taal',
            url: 'https://www.youtube.com/watch?v=E2EytVid123',
            published_at: '2026-12-27T17:00:00+01:00',
            duration_sec: 540,
            youtube_id: 'E2EytVid123',
            summary: 'Korte uitzending voor E2E.',
            progress: { status: 'unread', progress_sec: 0, scroll_ratio: 0 },
          },
          paragraphs: [],
          youtube_id: 'E2EytVid123',
          transcript_available: true,
          cues: [
            { start_ms: 10000, duration_ms: 4000, text: 'De kinderen wachten op de trein.' },
          ],
        }),
      })
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        item: {
          id,
          source: 'nos_news',
          external_id: '990001',
          channel: 'binnenland',
          title: 'E2E nieuwsbericht over de trein',
          url: 'https://nos.nl/artikel/990001-e2e-trein',
          published_at: '2026-12-27T10:00:00+01:00',
          duration_sec: null,
          youtube_id: null,
          summary: 'De kinderen wachten op de trein.',
          progress: { status: 'unread', progress_sec: 0, scroll_ratio: 0 },
        },
        paragraphs: [
          { type: 'paragraph', text: 'De kinderen wachten op de trein.' },
        ],
        youtube_id: null,
        transcript_available: false,
        cues: [],
      }),
    })
  })
  // Prevent external YouTube iframe/API requests in offline E2E.
  await page.context().route(url => url.hostname.includes('youtube'), route =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '' }))

  await page.goto('/studio/')
  await expect(page.getByRole('heading', { name: 'E2E nieuwsbericht over de trein' })).toBeVisible()

  await page.getByText('kinderen', { exact: true }).click()
  await expect(page.getByText('child', { exact: true })).toBeVisible()

  const promotePromise = page.waitForResponse(
    res => res.request().method() === 'POST' && res.url().endsWith('/api/words/promote'),
  )
  await page.getByRole('button', { name: 'Add to deck' }).click()
  const promoteRes = await promotePromise
  expect([200, 201]).toContain(promoteRes.status())
  const promoted = await promoteRes.json()
  expect(promoted).toMatchObject({
    deck_name: 'Studio',
    word: { lemma: 'kind' },
    saved_sentence: { source_type: 'studio' },
  })
  await expect(page.getByRole('button', { name: 'In deck' })).toBeVisible()

  await page.getByRole('button', { name: 'Watch', exact: true }).click()
  await expect(page).toHaveURL(/mode=watch/)
  await expect(page.getByRole('heading', { name: 'E2E Journaal in Makkelijke Taal' })).toBeVisible()

  await page.getByRole('button', { name: 'Language', exact: true }).click()
  await expect(page.getByRole('button', { name: '精听', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Language', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Watch', exact: true })).toBeVisible()

  errors.assertClean()
})

test('mobile viewport renders responsive Studio Login, News, bottom-sheet Inspector, and local Books', async ({ page }) => {
  const errors = watchErrors(page)
  await page.setViewportSize({ width: 390, height: 844 })

  await page.goto('/studio/')
  await expect(page.getByText('Desktop screen recommended')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Sign in to Thoth Studio' })).toBeVisible()
  const backLink = page.getByRole('link', { name: /Back to Thoth/i })
  await expect(backLink).toHaveAttribute('href', '/')

  await page.getByLabel('Email').fill(sharedStudioEmail)
  await page.getByLabel('Password').fill('StrongPass123!')
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(page.getByRole('navigation', { name: 'Studio navigation' })).toBeVisible()
  await page.getByRole('button', { name: 'Books', exact: true }).click()
  await page.getByRole('button', { name: /Import/i }).first().click()
  await page.getByRole('tab', { name: 'Paste Text' }).click()
  await page.getByLabel('Paste Text').fill('De kinderen wachten op de trein.')
  await page.getByRole('button', { name: 'Open in reader' }).click()
  await expect(page.getByText('kinderen', { exact: true })).toBeVisible()
  await page.getByText('kinderen', { exact: true }).click()
  await expect(page.getByText('child', { exact: true })).toBeVisible()

  errors.assertClean()
})

test('demo Studio omits credential inputs and blocks write and external-fetch endpoints', async ({ page }) => {
  const base = process.env.E2E_DEMO_BASE_URL!
  const errors = watchErrors(page)
  await page.setViewportSize({ width: 1280, height: 800 })

  await page.goto(base + '/studio/')
  await expect(page.getByRole('button', { name: 'Try Demo' })).toBeVisible()
  await expect(page.locator('input')).toHaveCount(0)

  const demoAuth = page.waitForResponse(
    res => res.request().method() === 'POST' && res.url().endsWith('/api/auth/demo') && res.status() === 200,
  )
  await page.getByRole('button', { name: 'Try Demo' }).click()
  const { token } = await (await demoAuth).json()

  for (const [method, path, data] of [
    ['POST', '/api/words/promote', { lemma: 'kind' }],
    ['POST', '/api/studio/fetch-url', { url: 'https://nos.nl/l/1' }],
    ['PUT', '/api/studio/items/1/progress', { status: 'done', progress_sec: 0, scroll_ratio: 1 }],
  ] as const) {
    const res = await page.request.fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${token}` },
      data,
    })
    expect(res.status(), `${method} ${path}`).toBe(403)
    expect(await res.json()).toEqual({ error: 'Unavailable in demo mode' })
  }

  errors.assertClean()
})
