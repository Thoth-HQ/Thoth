import { expect, test, type Page } from '@playwright/test'
import { createSilentWavDataUrl } from '../src/audio/player'

const wordGlosses: Record<string, RegExp> = {
  eten: /\bto eat\b/i,
  uitspraak: /\bpronunciation\b/i,
}

function watchErrors(page: Page, options: { allowLogin401?: boolean; strictAudio?: boolean } = {}) {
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
      await graduatePromise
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

test('review FSRS submission completes and persists across reload', async ({ page }) => {
  const email = process.env.E2E_REVIEW_EMAIL
  const password = process.env.E2E_REVIEW_PASSWORD
  expect(email, 'E2E_REVIEW_EMAIL must be set').toBeTruthy()
  expect(password, 'E2E_REVIEW_PASSWORD must be set').toBeTruthy()

  await page.setViewportSize({ width: 402, height: 874 })
  const errors = watchErrors(page)

  await signInViaUI(page, email!, password!)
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
  await submitPromise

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

test('mistake two-step clearing, dismiss, and separable-verb cloze flow', async ({ page }) => {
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
  const clozeAttempt = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/api/practice/attempts') && res.status() === 200)
  await page.getByRole('button', { name: 'Check' }).click()
  await clozeAttempt
  await expect(page.getByText('Correct', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Finish' }).click()
  await expect(page.getByRole('heading', { name: '1 / 1' })).toBeVisible()

  // Seed one active mistake via the verb drill, then verify clearing and dismiss on MistakesPage.
  const forms: Record<string, Record<string, string>> = {
    eten: { Present: 'eet', 'Past sg.': 'at', 'Past pl.': 'aten', Participle: 'gegeten' },
    leven: { Present: 'leeft', 'Past sg.': 'leefde', 'Past pl.': 'leefden', Participle: 'geleefd' },
    wagen: { Present: 'waagt', 'Past sg.': 'waagde', 'Past pl.': 'waagden', Participle: 'gewaagd' },
    opbellen: { Present: 'belt op', 'Past sg.': 'belde op', 'Past pl.': 'belden op', Participle: 'opgebeld' },
  }
  await page.goto('/practice/verbs')
  await expect(page.getByText('1 / 4', { exact: true })).toBeVisible()
  const verbAttempt = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/api/practice/attempts') && res.status() === 200)
  await page.getByRole('button', { name: 'Show answer' }).click()
  const verbRes = await verbAttempt
  expect(await verbRes.json()).toMatchObject({ mistake_state: 'open' })

  await page.goto('/practice')
  const mistakesCard = page.getByRole('link', { name: /Mistakes\s*1\s*Start/i })
  await expect(mistakesCard).toBeVisible()
  await mistakesCard.click()
  await expect(page).toHaveURL('/practice/mistakes')

  for (const vp of [{ width: 375, height: 812 }, { width: 402, height: 874 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(vp)
    const overflow = await page.getByRole('main').evaluate(main => Math.max(
      document.documentElement.scrollWidth - window.innerWidth,
      main.scrollWidth - main.clientWidth,
    ))
    expect(overflow, `/practice/mistakes at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(0)
  }
  await page.setViewportSize({ width: 402, height: 874 })

  const mistakeLemma = (await page.getByRole('heading', { level: 1 }).innerText()).trim()
  const mistakeTense = (await page.getByText(/^(Present|Past sg\.|Past pl\.|Participle)$/).innerText()).trim()
  const expectedForm = forms[mistakeLemma]?.[mistakeTense]
  expect(expectedForm, `unexpected mistake form for ${mistakeLemma} (${mistakeTense})`).toBeTruthy()
  await page.getByRole('textbox', { name: 'Conjugate ' + mistakeLemma }).fill(expectedForm)
  const clearingRes = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/api/practice/attempts') && res.status() === 200)
  await page.getByRole('button', { name: 'Check' }).click()
  expect(await (await clearingRes).json()).toMatchObject({ mistake_state: 'clearing' })
  await expect(page.getByText('Cleared once', { exact: true })).toBeVisible()

  const dismissRes = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/api/practice/mistakes/dismiss') && res.status() === 200)
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await dismissRes
  await expect(page.getByRole('heading', { name: 'Mistakes cleared' })).toBeVisible()

  await page.getByRole('link', { name: 'Back to Practice' }).click()
  await expect(page).toHaveURL('/practice')
  await expect(page.getByRole('link', { name: /Mistakes/i })).toBeHidden()
  errors.assertClean()
})

test('grammar word order resolves via transfer sentence and keeps FSRS isolated', async ({ page }) => {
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
  const missReq = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/api/practice/attempts') && res.status() === 200)
  await page.getByRole('button', { name: 'Check' }).click()
  const missRes = await missReq
  expect(missRes.request().postDataJSON()).not.toHaveProperty('word_id')
  expect(await missRes.json()).toMatchObject({ mistake_state: 'open' })
  await expect(page.getByText('Verb stays in second position', { exact: true })).toBeVisible()

  await page.goto('/practice')
  await page.getByRole('link', { name: /Mistakes\s*1\s*Start/i }).click()
  await expect(page).toHaveURL('/practice/mistakes')
  await expect(page.getByText('Vanavond', { exact: true })).toBeVisible()
  const transferBank = page.getByRole('group', { name: 'Available words' })
  for (const token of ['eten', 'we', 'thuis']) {
    await transferBank.getByRole('button', { name: token, exact: true }).click()
  }
  const resolveReq = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/api/practice/attempts') && res.status() === 200)
  await page.getByRole('button', { name: 'Check' }).click()
  expect(await (await resolveReq).json()).toMatchObject({ mistake_state: 'resolved' })
  await expect(page.getByText('Resolved', { exact: true })).toBeVisible()

  await page.goto('/practice/grammar/separable')
  await expect(page.getByText('Ik', { exact: true })).toBeVisible()
  const sepBank = page.getByRole('group', { name: 'Available words' })
  for (const token of ['bel', 'je', 'morgen', 'op']) {
    await sepBank.getByRole('button', { name: token, exact: true }).click()
  }
  const sepReq = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/api/practice/attempts') && res.status() === 200)
  await page.getByRole('button', { name: 'Check' }).click()
  expect((await sepReq).status()).toBe(200)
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
  const errors = watchErrors(page)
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
    await page.goto('/login')
    await expect(page.getByRole('button', { name: 'Try Demo' })).toBeVisible()
    await assertNoOverflow(`/login at ${viewport.width}x${viewport.height}`)
  }

  await page.setViewportSize({ width: 402, height: 874 })
  await page.goto('/login')
  const demoAuthPromise = page.waitForResponse(
    res => res.request().method() === 'POST' && res.url().includes('/api/auth/demo') && res.status() === 200,
  )
  await page.getByRole('button', { name: 'Try Demo' }).click()
  await demoAuthPromise
  await expect(page.getByRole('heading', { name: 'Check in' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Learn\s+[1-9]\d*$/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Review\s+[1-9]\d*$/ })).toBeVisible()
  await assertNoOverflow('/ after Try Demo at 402x874')

  await page.goto('/practice')
  await expect(page.getByRole('link', { name: /Mistakes/ })).toBeVisible()
  await assertNoOverflow('/practice at 402x874')

  for (const viewport of viewports) {
    await page.setViewportSize(viewport)
    await page.goto('/me')
    await expect(page.getByText('4 day streak')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Reset demo' })).toBeVisible()
    await assertNoOverflow(`/me at ${viewport.width}x${viewport.height}`)
  }

  const resetPromise = page.waitForResponse(
    res => res.request().method() === 'POST' && res.url().includes('/api/demo/reset') && res.status() === 200,
  )
  const statsRefreshPromise = page.waitForResponse(
    res => res.request().method() === 'GET' && res.url().includes('/api/stats') && res.status() === 200,
  )
  await page.getByRole('button', { name: 'Reset demo' }).click()
  await resetPromise
  await statsRefreshPromise
  await expect(page.getByRole('button', { name: 'Reset demo' })).toBeEnabled()

  errors.assertClean()
})
