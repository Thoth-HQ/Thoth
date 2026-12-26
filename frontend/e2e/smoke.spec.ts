import { execFileSync } from 'node:child_process'
import { expect, test, type Page } from '@playwright/test'
import { createSilentWavDataUrl } from '../src/audio/player'

const wordGlosses: Record<string, RegExp> = {
  eten: /\bto eat\b/i,
  uitspraak: /\bpronunciation\b/i,
}

function watchErrors(page: Page, options: { allowDemoReset?: boolean; allowLogin401?: boolean; strictAudio?: boolean } = {}) {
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
    if (!options.strictAudio && url.includes('/audio/') && text.includes('404')) return
    if (options.allowDemoReset && url.includes('/api/stats') && text.includes('401')) return
    if (options.allowLogin401 && url.includes('/api/auth/login') && text.includes('401')) return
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

async function registerViaUI(page: Page, email: string, password: string, name: string) {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel(/Name/).fill(name)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'Check in' })).toBeVisible()
}

async function signInViaUI(page: Page, email: string, password: string) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: /Check(?:ed)? in/ })).toBeVisible()
}

test('auth guard, invalid login, registration, and session reload persistence', async ({ page }) => {
  await page.setViewportSize({ width: 402, height: 874 })
  const errors = watchErrors(page, { allowLogin401: true })

  await page.goto('/stats')
  await expect(page).toHaveURL(/\/login$/)

  const email = `e2e-auth-${Date.now()}@example.invalid`
  await page.getByLabel('Email').fill(email)
  await expect(page.getByRole('button', { name: 'Try Demo' })).toHaveCount(0)
  await page.getByLabel('Password').fill('wrong-password')
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(page.getByRole('alert')).toHaveText('Incorrect email or password')
  await expect(page.getByLabel('Email')).toHaveValue(email)

  await registerViaUI(page, email, 'StrongPass123!', 'Auth Test')
  await expect(page.getByRole('button', { name: /Learn\s*2/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Review\s*0/ })).toBeVisible()

  await page.reload()
  await expect(page.getByRole('heading', { name: 'Check in' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Learn\s*2/ })).toBeVisible()

  errors.assertClean()
})

test('learn three-stage graduation persists across reload', async ({ page }) => {
  await page.setViewportSize({ width: 402, height: 874 })
  const errors = watchErrors(page)

  const email = `e2e-learn-${Date.now()}@example.invalid`
  await registerViaUI(page, email, 'StrongPass123!', 'Learn Test')

  await page.getByRole('button', { name: /Learn\s*2/ }).click()
  await expect(page).toHaveURL(/\/learn$/)

  const seen = new Map<string, number>()
  let graduated = false

  for (let step = 0; step < 12 && !graduated; step++) {
    const heading = page.locator('h1[lang="nl"]')
    await expect(heading).toBeVisible()
    const lemma = (await heading.innerText()).trim()
    const gloss = wordGlosses[lemma]
    expect(gloss, `unexpected seeded lemma: ${lemma}`).toBeDefined()
    const count = (seen.get(lemma) ?? 0) + 1
    seen.set(lemma, count)

    const showAnswer = page.getByRole('button', { name: 'Show answer' })
    if (await showAnswer.isVisible()) {
      await page.getByRole('button', { name: gloss }).click()
    } else {
      await page.getByRole('button', { name: 'Know', exact: true }).click()
    }

    const nextButton = page.getByRole('button', { name: 'Next', exact: true })
    await expect(nextButton).toBeVisible()

    if (count === 3) {
      const graduatePromise = page.waitForResponse(
        res => res.request().method() === 'POST' && res.url().includes('/api/learn/graduate') && res.status() === 200,
      )
      await nextButton.click()
      const graduate = await graduatePromise
      expect(graduate.request().headers()['idempotency-key']).toBeTruthy()
      expect(graduate.request().postDataJSON()).toMatchObject({
        deck_id: expect.any(Number), session_version: 1, had_errors: false,
      })
      graduated = true
    } else {
      await nextButton.click()
      await expect(nextButton).toBeHidden()
    }
  }

  expect(graduated, 'expected one word to graduate via POST /api/learn/graduate').toBe(true)

  await page.goto('/')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Checked in' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Learn\s*1/ })).toBeVisible()

  errors.assertClean()
})

test('switching away and back invalidates a Learn checkpoint and rejects the old session', async ({ page }) => {
  await registerViaUI(page, `e2e-switch-${Date.now()}@example.invalid`, 'StrongPass123!', 'Deck Test')
  await page.getByRole('button', { name: /Learn\s*2/ }).click()
  await page.getByRole('button', { name: wordGlosses.eten }).click()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  const checkpoint = () => page.evaluate(() => JSON.parse(localStorage.getItem('thoth.learn.checkpoint.v1') ?? 'null'))
  await expect.poll(async () => (await checkpoint())?.queue.some((entry: { stage: number }) => entry.stage === 1)).toBe(true)
  const saved = await checkpoint()
  await page.goto('/library?view=decks')
  await page.getByRole('tab', { name: 'Catalog' }).click()
  const core = page.getByRole('button').filter({ hasText: 'Core' })
  const general = page.getByRole('button').filter({ hasText: 'General' })
  await core.click()
  await expect(general).toBeEnabled()
  expect(await checkpoint()).toBeNull()
  await general.click()
  await expect(core).toBeEnabled()

  const headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('thoth.token')) }
  const fresh = await (await page.request.get('/api/learn/session', { headers })).json()
  expect(fresh).toMatchObject({ deck_id: saved.deckId, session_version: saved.sessionVersion + 2 })
  const data = { word_id: fresh.items[0].word.id, deck_id: saved.deckId, session_version: saved.sessionVersion, had_errors: false }
  expect((await page.request.post('/api/learn/graduate', { headers, data })).status()).toBe(400)
  const stale = await page.request.post('/api/learn/graduate', {
    headers: { ...headers, 'Idempotency-Key': 'stale-session' }, data,
  })
  expect(stale.status()).toBe(409)
})

test('a due word is reviewable after 150 reviews and stays complete across reload', async ({ page }) => {
  const email = process.env.E2E_REVIEW_EMAIL
  const password = process.env.E2E_REVIEW_PASSWORD
  expect(email, 'E2E_REVIEW_EMAIL must be set').toBeTruthy()
  expect(password, 'E2E_REVIEW_PASSWORD must be set').toBeTruthy()

  await page.setViewportSize({ width: 402, height: 874 })
  const errors = watchErrors(page)

  const home = page.waitForResponse(res => res.url().endsWith('/api/home') && res.ok())
  await signInViaUI(page, email!, password!)
  expect(await (await home).json()).toMatchObject({ today_reviewed: 150, review_due: 1 })
  await expect(page.getByRole('button', { name: /Review\s*1/ })).toBeVisible()
  await page.getByRole('button', { name: /Review\s*1/ }).click()
  await expect(page).toHaveURL(/\/review$/)

  await expect(page.locator('h1[lang="nl"]')).toHaveText('eten')
  await page.getByRole('button', { name: 'Show answer' }).click()
  await expect(page.getByText('to eat')).toBeVisible()
  await expect(page.getByText('food')).toBeVisible()

  const submitPromise = page.waitForResponse(
    res => res.request().method() === 'POST' && res.url().includes('/api/review/submit') && res.status() === 200,
  )
  await page.getByRole('button', { name: /Good/ }).click()
  const submit = await submitPromise
  expect(submit.request().headers()['idempotency-key']).toBeTruthy()
  expect(submit.request().postDataJSON()).toMatchObject({ rating: 'good', schedule_version: 1 })
  expect(await submit.json()).toMatchObject({ schedule_version: 2 })

  await expect(page.getByRole('heading', { name: 'All due reviews done for today' })).toBeVisible()

  await page.getByRole('link', { name: 'Back to Home' }).click()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Checked in' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Review\s*0/ })).toBeVisible()

  errors.assertClean()
})

test('verb practice saves three correct answers and retries the exact missed card', async ({ page }) => {
  await page.setViewportSize({ width: 402, height: 874 })
  const errors = watchErrors(page, { strictAudio: true })
  // The CI seed includes audio URLs but no media files.
  const silence = Buffer.from(createSilentWavDataUrl(100).split(',')[1], 'base64')
  await page.context().route('**/audio/words/*.mp3', route => route.fulfill({ contentType: 'audio/wav', body: silence }))
  const forms: Record<string, Record<string, string>> = {
    eten: { Present: 'eet', 'Past sg.': 'at', 'Past pl.': 'aten', Participle: 'gegeten' },
    leven: { Present: 'leeft', 'Past sg.': 'leefde', 'Past pl.': 'leefden', Participle: 'geleefd' },
    wagen: { Present: 'waagt', 'Past sg.': 'waagde', 'Past pl.': 'waagden', Participle: 'gewaagd' },
    opbellen: { Present: 'belt op', 'Past sg.': 'belde op', 'Past pl.': 'belden op', Participle: 'opgebeld' },
  }
  async function checkWidth() {
    const overflow = await page.getByRole('main').evaluate(main => Math.max(
      document.documentElement.scrollWidth - window.innerWidth, main.scrollWidth - main.clientWidth,
      ...Array.from(main.querySelectorAll('div'), div => div.scrollWidth - div.clientWidth),
    ))
    expect(overflow, 'horizontal overflow at 402×874').toBeLessThanOrEqual(0)
  }

  await registerViaUI(page, `e2e-verbs-${Date.now()}@example.invalid`, 'StrongPass123!', 'Verb Test')
  await page.getByRole('link', { name: 'Practice', exact: true }).click()
  await expect(page).toHaveURL('/practice')
  await page.getByRole('link', { name: 'Verbs', exact: true }).click()
  await expect(page).toHaveURL('/practice/verbs')

  const heading = page.getByRole('heading', { level: 1 })
  const tense = page.getByText(/^(Present|Past sg\.|Past pl\.|Participle)$/)
  let missedLemma = ''
  let missedTense = ''
  const seen = new Set<string>()
  for (let n = 1; n <= 4; n++) {
    await expect(page.getByText(`${n} / 4`, { exact: true })).toBeVisible()
    const lemma = await heading.innerText()
    const label = await tense.innerText()
    const answer = forms[lemma]?.[label]
    expect(answer, `unexpected seeded verb form for ${lemma} (${label})`).toBeTruthy()
    seen.add(lemma)
    await checkWidth()
    if (n === 1) {
      missedLemma = lemma
      missedTense = label
      await page.getByRole('button', { name: 'Show answer' }).click()
      await expect(page.getByText('Missed', { exact: true })).toBeVisible()
    } else {
      await page.getByRole('textbox', { name: 'Conjugate ' + lemma }).fill(answer)
      await page.getByRole('button', { name: 'Check' }).click()
      await expect(page.getByText('Correct', { exact: true })).toBeVisible()
    }
    await checkWidth()
    if (n < 4) await page.getByRole('button', { name: 'Next' }).click()
  }
  expect(seen.size).toBe(4)
  const finish = page.waitForResponse(res =>
    res.request().method() === 'POST' && res.url().endsWith('/api/practice/sprint/finish'))
  await page.getByRole('button', { name: 'Finish' }).click()
  const response = await finish
  expect(response.status()).toBe(200)
  expect(response.request().postDataJSON()).toMatchObject({ total: 4, correct: 3 })
  await expect(heading).toHaveText('3 / 4')
  await checkWidth()
  await page.getByRole('button', { name: 'Practice 1 again' }).click()
  await expect(page.getByText('1 / 1', { exact: true })).toBeVisible()
  await expect(page.getByText('0/0', { exact: true })).toBeVisible()
  await expect(heading).toHaveText(missedLemma)
  await expect(tense).toHaveText(missedTense)
  await checkWidth()
  await page.getByRole('link', { name: 'Back to Practice' }).click()
  await expect(page).toHaveURL('/practice')
  await expect(heading).toHaveText('Practice')
  errors.assertClean()
})

async function finishDrill(page: Page, total: number, correct: number) {
  const finish = page.waitForResponse(res =>
    res.request().method() === 'POST' && res.url().endsWith('/api/practice/sprint/finish'))
  await page.getByRole('button', { name: 'Finish' }).click()
  const response = await finish
  expect(response.status()).toBe(200)
  expect(response.request().headers()['idempotency-key']).toBeTruthy()
  expect(response.request().postDataJSON()).toEqual({ total, correct, duration_ms: expect.any(Number) })
  expect(await response.json()).toMatchObject({ recorded: true, already_recorded: false })
  await expect(page.getByRole('heading', { name: `${correct} / ${total}` })).toBeVisible()
}

test('separable-verb cloze records a completed round from a saved sentence', async ({ page }) => {
  await page.setViewportSize({ width: 402, height: 874 })
  const errors = watchErrors(page, { strictAudio: true })
  const silence = Buffer.from(createSilentWavDataUrl(100).split(',')[1], 'base64')
  await page.context().route('**/audio/words/*.mp3', route => route.fulfill({ contentType: 'audio/wav', body: silence }))

  const email = `e2e-stage2b-${Date.now()}@example.invalid`
  await registerViaUI(page, email, 'StrongPass123!', 'Stage2B Test')

  // Bookmark a separable-verb sentence from Library corpus search and complete dual-blank Cloze.
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  await expect(page).toHaveURL('/library')
  await page.getByLabel('Look up Dutch word').fill('opbellen')
  const matches = page.getByRole('list', { name: 'Dictionary matches' })
  await matches.getByRole('button', { name: /opbellen/i }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Examples' }).click()
  const saveRow = dialog.locator('li', { hasText: 'Ik bel je vanavond op.' })
  await expect(saveRow).toBeVisible()
  const saveReq = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/api/sentences') && res.status() === 201)
  await saveRow.getByRole('button', { name: 'Save sentence' }).click()
  await saveReq
  await dialog.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('link', { name: 'Sentences' }).click()
  await expect(page).toHaveURL('/library?view=sentences')
  const savedItem = page.locator('li', { hasText: 'Ik bel je vanavond op.' })
  await expect(savedItem).toBeVisible()
  await savedItem.getByRole('link', { name: 'Cloze' }).click()
  await expect(page).toHaveURL(/\/practice\/cloze\?source=sentences&sentence_id=\d+&from=library-sentences/)

  await expect(page.getByLabel('Verb stem')).toBeVisible()
  await expect(page.getByLabel('Verb particle')).toBeVisible()
  await page.getByLabel('Verb stem').fill('bel')
  await page.getByLabel('Verb particle').fill('op')
  await page.getByRole('button', { name: 'Check' }).click()
  await expect(page.getByText('Correct', { exact: true })).toBeVisible()
  await finishDrill(page, 1, 1)
  errors.assertClean()
})

test('grammar word order records duration and keeps FSRS isolated', async ({ page }) => {
  await page.setViewportSize({ width: 402, height: 874 })
  const errors = watchErrors(page)

  await registerViaUI(page, `e2e-stage2c-${Date.now()}@example.invalid`, 'StrongPass123!', 'Stage2C Test')
  await page.getByRole('link', { name: 'Practice', exact: true }).click()
  await expect(page).toHaveURL('/practice')
  await expect(page.getByRole('heading', { name: 'Grammar', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Word order', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Separable verbs', exact: true })).toBeVisible()

  await page.getByRole('link', { name: 'Word order', exact: true }).click()
  await expect(page).toHaveURL('/practice/grammar/v2')
  for (const vp of [{ width: 375, height: 812 }, { width: 402, height: 874 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(vp)
    const overflow = await page.getByRole('main').evaluate(main => Math.max(
      document.documentElement.scrollWidth - window.innerWidth,
      main.scrollWidth - main.clientWidth,
    ))
    expect(overflow, `/practice/grammar/v2 at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(0)
  }
  await page.setViewportSize({ width: 402, height: 874 })

  const bank = page.getByRole('group', { name: 'Available words' })
  for (const token of ['ik', 'ga', 'naar', 'Amsterdam']) {
    await bank.getByRole('button', { name: token, exact: true }).click()
  }
  await page.getByRole('button', { name: 'Check' }).click()
  await expect(page.getByText('Verb stays in second position', { exact: true })).toBeVisible()

  for (let i = 1; i < 10; i++) {
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByRole('button', { name: 'Show answer' }).click()
  }
  await finishDrill(page, 10, 0)

  await page.goto('/practice/grammar/separable')
  await expect(page.getByText('Ik', { exact: true })).toBeVisible()
  const sepBank = page.getByRole('group', { name: 'Available words' })
  for (const token of ['bel', 'je', 'morgen', 'op']) {
    await sepBank.getByRole('button', { name: token, exact: true }).click()
  }
  await page.getByRole('button', { name: 'Check' }).click()
  await expect(page.getByText('Correct', { exact: true })).toBeVisible()
  await expect(page.getByText('Ik bel je morgen op.', { exact: true })).toBeVisible()

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Check in', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /Learn\s*2/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Review\s*0/ })).toBeVisible()
  errors.assertClean()
})

test('dictionary search reduces inflections and opens lookup sheet with corpus examples', async ({ page }) => {
  await page.setViewportSize({ width: 402, height: 874 })
  const errors = watchErrors(page)

  const email = `e2e-dict-${Date.now()}@example.invalid`
  await registerViaUI(page, email, 'StrongPass123!', 'Dict Test')

  await page.getByRole('link', { name: 'Library' }).click()
  await expect(page).toHaveURL(/\/library$/)

  await page.getByLabel('Look up Dutch word').fill('liepen')
  const matches = page.getByRole('list', { name: 'Dictionary matches' })
  await expect(matches).toBeVisible()
  const lopenMatch = matches.getByRole('button', { name: /lopen.*from liepen/i })
  await expect(lopenMatch).toBeVisible()
  await lopenMatch.click()

  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('heading', { name: 'lopen', exact: true })).toBeVisible()
  await expect(dialog.getByText('to walk')).toBeVisible()

  await dialog.getByRole('button', { name: 'Examples' }).click()
  await expect(dialog.getByText('We lopen langs het kanaal.')).toBeVisible()

  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()

  errors.assertClean()
})

test('legacy links preserve saved views and preferences', async ({ page }) => {
  const errors = watchErrors(page)
  await registerViaUI(page, `e2e-links-${Date.now()}@example.invalid`, 'StrongPass123!', 'Links Test')
  for (const [source, target, heading] of [
    ['/decks?view=sentences', '/library?view=sentences', 'Sentences'],
    ['/decks?tab=plan', '/me', 'Me'],
    ['/stats?tab=preferences', '/me?tab=preferences', 'Preferences'],
  ]) {
    await page.goto(source)
    await expect(page).toHaveURL(target)
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()
  }
  errors.assertClean()
})

test('responsive layouts render without horizontal overflow on mobile and desktop', async ({ page }) => {
  const errors = watchErrors(page)
  const email = `e2e-layout-${Date.now()}@example.invalid`
  await registerViaUI(page, email, 'StrongPass123!', 'Layout Test')

  const viewports = [
    { width: 375, height: 812 },
    { width: 402, height: 874 },
    { width: 1280, height: 800 },
  ]
  const routes = ['/', '/practice', '/library', '/me']

  for (const viewport of viewports) {
    await page.setViewportSize(viewport)
    for (const route of routes) {
      await page.goto(route)
      const nav = page.getByRole('navigation', { name: 'Primary navigation' })
      for (const label of ['Home', 'Practice', 'Library', 'Me']) {
        await expect(nav.getByText(label, { exact: true })).toBeVisible()
      }
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await page.waitForLoadState('networkidle')
      const overflow = await page.getByRole('main').evaluate(main => Math.max(
        document.documentElement.scrollWidth - window.innerWidth,
        main.scrollWidth - main.clientWidth,
      ))
      expect(overflow, `${route} at ${viewport.width}x${viewport.height}`).toBeLessThanOrEqual(0)
    }
  }

  errors.assertClean()
})

test('Try Demo one-click login, golden state, responsive layout, and reset', async ({ page }) => {
  const base = process.env.E2E_DEMO_BASE_URL!
  const errors = watchErrors(page, { allowDemoReset: true })
  const viewports = [
    { width: 402, height: 874 },
    { width: 375, height: 812 },
    { width: 1280, height: 800 },
  ]

  const assertNoOverflow = async (label: string) => {
    const overflow = await page.getByRole('main').evaluate(main => Math.max(
      document.documentElement.scrollWidth - window.innerWidth,
      main.scrollWidth - main.clientWidth,
    ))
    expect(overflow, label).toBeLessThanOrEqual(0)
  }

  for (const viewport of viewports) {
    await page.setViewportSize(viewport)
    await page.goto(base + '/login')
    await expect(page.getByRole('button', { name: 'Try Demo' })).toBeVisible()
    await expect(page.locator('input')).toHaveCount(0)
    await expect(page.getByText('Create an account')).toHaveCount(0)
    await assertNoOverflow(`/login at ${viewport.width}x${viewport.height}`)
  }

  await page.setViewportSize({ width: 402, height: 874 })
  await page.goto(base + '/login')
  const demoAuthPromise = page.waitForResponse(
    res => res.request().method() === 'POST' && res.url().includes('/api/auth/demo') && res.status() === 200,
  )
  await page.getByRole('button', { name: 'Try Demo' }).click()
  await demoAuthPromise
  await expect(page.getByRole('heading', { name: 'Check in' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Learn\s+[1-9]\d*$/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Review\s+[1-9]\d*$/ })).toBeVisible()
  await assertNoOverflow('/ after Try Demo at 402x874')

  await page.goto(base + '/practice')
  await assertNoOverflow('/practice at 402x874')

  for (const viewport of viewports) {
    await page.setViewportSize(viewport)
    await page.goto(base + '/me')
    await expect(page.getByText('4 day streak')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Reset demo' })).toHaveCount(0)
    await assertNoOverflow(`/me at ${viewport.width}x${viewport.height}`)
  }

  await page.goto(base + '/library?view=decks')
  await expect(page.getByText('Dutch Essentials')).toBeVisible()
  await expect(page.getByText('New deck')).toHaveCount(0)
  await page.goto(base + '/learn')
  await page.getByRole('button', { name: 'Show answer' }).click()
  for (const name of ['Add note', 'Edit', 'Save sentence', 'Remove saved sentence', 'Add to deck']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
  }
  const token = await page.evaluate(() => localStorage.getItem('thoth.token'))
  for (const [method, path] of [['POST', 'decks'], ['PUT', 'words/1/note'], ['POST', 'sentences']]) {
    const response = await page.request.fetch(base + '/api/' + path, {
      method, headers: { Authorization: 'Bearer ' + token }, data: {},
    })
    expect(response.status()).toBe(403)
    expect(await response.json()).toEqual({ error: 'Unavailable in demo mode' })
  }
  await page.goto(base + '/me')
  await expect(page.getByText('4 day streak')).toBeVisible()
  const reset = execFileSync(process.env.E2E_SERVER_BIN!, ['admin', 'demo', 'reset', '--json'], {
    env: { ...process.env, DEMO_MODE: 'true', DATABASE_URL: process.env.E2E_DEMO_DATABASE_URL },
    encoding: 'utf8',
  })
  expect(JSON.parse(reset)).toMatchObject({ reset: true, user_id: expect.any(Number), session_version: expect.any(Number) })
  const stale = page.waitForResponse(res => res.url().includes('/api/stats') && res.status() === 401)
  let reentries = 0
  page.on('request', req => { if (req.url().endsWith('/api/auth/demo')) reentries++ })
  await page.reload()
  expect(await (await stale).json()).toEqual({ error: 'demo_session_reset' })
  await expect(page).toHaveURL(base + '/')
  await expect(page.getByRole('heading', { name: 'Check in' })).toBeVisible()
  expect(reentries).toBe(1)
  expect(await page.evaluate(() => localStorage.getItem('thoth.token'))).not.toBe(token)
  errors.assertClean()
})

test('local captures persist in IndexedDB without server capture CRUD and WordDetail omits Photo', async ({ page }) => {
  await page.setViewportSize({ width: 402, height: 874 })
  const errors = watchErrors(page)
  const legacyCapturePosts: string[] = []
  page.on('request', req => {
    const path = new URL(req.url()).pathname
    if (req.method() === 'POST' && path === '/api/captures') legacyCapturePosts.push(path)
  })
  // Prevent offline OCR CDN requests from stalling or logging console errors.
  await page.route(url => url.hostname !== '127.0.0.1' && url.hostname !== 'localhost', route =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }))

  await signInViaUI(page, process.env.E2E_MEDIA_EMAIL!, process.env.E2E_MEDIA_PASSWORD!)

  // Verify WordDetail omits any Photo button in Learn.
  await page.getByRole('button', { name: /^Learn\s+[1-9]\d*$/ }).click()
  await page.getByRole('button', { name: 'Show answer' }).click()
  await expect(page.getByRole('button', { name: /Photo/i })).toHaveCount(0)

  await page.goto('/library?view=captures')
  await expect(page.getByRole('heading', { name: 'Captures' })).toBeVisible()
  const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  await page.getByLabel('Choose capture photo').setInputFiles({
    name: 'sign.png', mimeType: 'image/png', buffer: png1x1,
  })
  await expect(page.getByRole('heading', { name: 'New capture' })).toBeVisible()
  await page.getByLabel('Extracted text').fill('Ik eet brood')
  const matchReq = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/api/captures/match'))
  const saveBtn = page.getByRole('button', { name: /^(?:Save|Save without text)$/ })
  await expect(saveBtn).toBeEnabled()
  await saveBtn.click()
  expect((await matchReq).status()).toBe(200)

  const detailDialog = page.getByRole('dialog')
  await expect(detailDialog.getByText('Ik eet brood')).toBeVisible()
  await detailDialog.getByRole('button', { name: 'Close' }).click()

  await page.reload()
  await expect(page.getByText('Ik eet brood')).toBeVisible()

  await page.getByRole('button', { name: /Ik eet brood/ }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByLabel('Delete capture').click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByText('No captures yet')).toBeVisible()

  expect(legacyCapturePosts).toEqual([])
  errors.assertClean()
})

test('missing audio falls back to device nl-NL SpeechSynthesis without calling server TTS lookup', async ({ page }) => {
  await page.setViewportSize({ width: 402, height: 874 })
  await page.addInitScript(() => {
    const spoken: string[] = []
    Object.defineProperty(window, '__spoken', { value: spoken, configurable: true })
    const voices = [{
      name: 'Mock NL', lang: 'nl-NL', localService: true, default: true, voiceURI: 'mock-nl',
    }]
    const synth = {
      speaking: false, pending: false, paused: false, onvoiceschanged: null,
      getVoices: () => voices,
      speak: (utterance: { text: string; onend?: (() => void) | null }) => {
        spoken.push(utterance.text)
        queueMicrotask(() => utterance.onend?.())
      },
      cancel: () => {},
      pause: () => {},
      resume: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    }
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true })
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      value: class {
        text: string
        lang = ''
        voice: unknown = null
        rate = 1
        onend: (() => void) | null = null
        onerror: ((event: unknown) => void) | null = null
        constructor(text: string) { this.text = text }
      },
      configurable: true,
    })
  })
  const errors = watchErrors(page)
  const ttsLookups: string[] = []
  page.on('request', req => {
    if (new URL(req.url()).pathname === '/api/tts/lookup') ttsLookups.push(req.url())
  })
  await page.route('**/audio/words/*.mp3', route => route.fulfill({ status: 404, body: '' }))

  await signInViaUI(page, process.env.E2E_MEDIA_EMAIL!, process.env.E2E_MEDIA_PASSWORD!)
  await page.getByRole('button', { name: /^Learn\s+[1-9]\d*$/ }).click()
  const lemma = (await page.locator('h1[lang="nl"]').innerText()).trim()
  await page.getByRole('button', { name: 'Play ' + lemma }).click()

  await expect.poll(() => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken)).toContain(lemma)
  expect(ttsLookups).toEqual([])
  errors.assertClean()
})

test('Dutch Essentials follows the synced language across reloads', async ({ page }) => {
  const base = process.env.E2E_DEMO_BASE_URL!
  const errors = watchErrors(page)
  await page.setViewportSize({ width: 402, height: 874 })
  await page.goto(base + '/login')
  const loginLang = page.getByRole('combobox', { name: 'Language' })
  await expect(loginLang).toBeVisible()
  await loginLang.selectOption('zh')
  await expect(page.getByRole('button', { name: '体验演示' })).toBeVisible()
  await page.getByRole('combobox', { name: '语言' }).selectOption('en')
  await expect(page.getByRole('button', { name: 'Try Demo' })).toBeVisible()
  await page.getByRole('button', { name: 'Try Demo' }).click()
  await expect(page.getByRole('heading', { name: 'Check in' })).toBeVisible()
  await expect(page.locator('main').getByRole('combobox', { name: 'Language' })).toBeVisible()

  async function switchLanguage(label: string, value: string) {
    const saved = page.waitForResponse(response => response.url().endsWith('/api/preferences') &&
      response.request().method() === 'PATCH')
    await page.getByRole('button', { name: label, exact: true }).click()
    expect(await (await saved).json()).toMatchObject({ language: value })
  }

  await page.getByRole('link', { name: 'Me', exact: true }).click()
  await page.getByRole('button', { name: 'Preferences' }).click()
  await expect(page.getByRole('group', { name: 'Language' })).toBeVisible()
  await switchLanguage('中文', 'zh')
  await expect(page.getByRole('heading', { name: '偏好设置' })).toBeVisible()
  await page.evaluate(() => {
    const user = JSON.parse(localStorage.getItem('thoth.user')!)
    localStorage.removeItem('thoth.prefs.v1.' + user.id)
  })
  await page.reload()
  await expect(page.getByRole('group', { name: '语言' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(page.getByRole('navigation').getByRole('link')).toHaveText(['首页', '练习', '词库', '我的'])
  await page.getByRole('link', { name: '词库', exact: true }).click()
  await page.getByLabel('查询荷兰语单词').fill('eten')
  await page.getByRole('list', { name: '匹配词条' }).getByRole('button', { name: /eten.*吃/ }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('吃', { exact: true })).toBeVisible()
  await expect(dialog.getByText('食物', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭' }).click()
  await page.getByRole('link', { name: '我的', exact: true }).click()
  await page.getByRole('button', { name: '偏好设置' }).click()
  await switchLanguage('English', 'en')
  await expect(page.getByRole('heading', { name: 'Preferences' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  errors.assertClean()
})
