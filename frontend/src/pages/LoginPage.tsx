import { useT, translate } from '../i18n/messages'
import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, getHealth, login, loginDemo, register } from '../api/client'
import { Backdrop } from '../components/Backdrop'
import { LanguageSelect } from '../components/LanguageSelect'
import type { AuthResult } from '../types/api'

const inputStyle = 'mt-1 min-h-12 w-full rounded-sm bg-[var(--surface-glass-strong)] px-3 text-base border border-black/10 focus:border-[var(--action-primary)]'

function message(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return translate('Incorrect email or password')
    if (error.status === 409) return translate('Email is already registered')
    if (error.status === 403) return translate('Registration is closed')
    if (error.status === 404) return translate('Demo is unavailable')
    if (error.status === 429) return translate('Too many attempts. Try again shortly.')
    if (error.status === 400) return translate('Check your email and password')
  }
  return translate('Unable to reach server. Try again later.')
}

export function LoginPage({ onLogin }: { onLogin: (result: AuthResult) => void }) {
  const t = useT()
  const [allowed, setAllowed] = useState(false)
  const [demoEnabled, setDemoEnabled] = useState<boolean>()
  const [joining, setJoining] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    getHealth().then(health => {
      if (current) {
        setAllowed(health.allow_registration === true)
        setDemoEnabled(health.demo_enabled === true)
      }
    }).catch(() => {
      if (current) {
        setAllowed(false)
        setDemoEnabled(false)
      }
    })
    return () => { current = false }
  }, [])

  async function enterDemo() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      onLogin(await loginDemo())
    } catch (reason) {
      setError(message(reason))
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email')).trim()
    const password = String(form.get('password'))
    if (joining && Array.from(password).length < 8) {
      setError(t('Password must be at least 8 characters'))
      return
    }
    setBusy(true)
    setError('')
    try {
      onLogin(joining ? await register(email, password, String(form.get('name')).trim()) : await login(email, password))
    } catch (reason) {
      setError(message(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="safe-frame pb-[env(safe-area-inset-bottom)] isolate h-[100dvh] overflow-y-auto">
      <Backdrop variant="soft" />
      <div className="relative flex min-h-full flex-col items-center justify-center gap-6 p-5">
        <div className="absolute left-4 top-4">
          <LanguageSelect surface="glass" onChange={() => setError('')} />
        </div>
        <h1 className="flex items-center gap-3 text-4xl font-semibold">
          <img src="/icons/thoth-mark.svg" alt="" aria-hidden="true" className="size-12 shrink-0" />
          Thoth
        </h1>
        {demoEnabled && <>
          <button type="button" disabled={busy} onClick={enterDemo}
            className="min-h-12 w-full max-w-sm rounded-sm bg-[var(--action-primary)] font-semibold text-white disabled:opacity-70">
            {t('Try Demo')}
          </button>
          {error && <p role="alert" className="font-medium text-[var(--accent-danger)]">{error}</p>}
        </>}
        {demoEnabled === false && <form className="frost flex w-full max-w-sm flex-col gap-4 rounded-lg p-5" onSubmit={submit} aria-busy={busy}>
          <div>
            <label htmlFor="email">{t('Email')}</label>
            <input id="email" name="email" className={inputStyle} type="email" autoComplete="email" required />
          </div>
          {joining && <div>
            <label htmlFor="name">{t('Name (optional)')}</label>
            <input id="name" name="name" className={inputStyle} type="text" autoComplete="nickname" />
          </div>}
          <div>
            <label htmlFor="password">{t('Password')}</label>
            <input id="password" name="password" className={inputStyle} type="password" required
              autoComplete={joining ? 'new-password' : 'current-password'} />
          </div>
          {error && <p role="alert" className="font-medium text-[var(--accent-danger)]">{error}</p>}
          <button type="submit" disabled={busy} className="min-h-12 rounded-sm bg-[var(--action-primary)] font-semibold text-white disabled:opacity-70">
            {joining ? t('Create account') : t('Sign in')}
          </button>
          {allowed && <button type="button" className="disabled:opacity-50" disabled={busy} onClick={() => {
            setJoining(!joining)
            setError('')
          }}>{joining ? t('Back to sign in') : t('Create an account')}</button>}
        </form>}
      </div>
    </main>
  )
}
