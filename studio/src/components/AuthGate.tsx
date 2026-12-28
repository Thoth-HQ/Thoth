import { useState, type FormEvent } from 'react'
import { ApiError, login, loginDemo, setToken } from '../api/client.ts'
import { t } from '../i18n.ts'
import type { AuthUser, Language } from '../types.ts'
import { ArrowUpRightIcon, ThothIbisIcon } from './Icons.tsx'

interface LoginScreenProps {
  lang: Language
  demoEnabled: boolean
  onAuthenticated: (token: string, user: AuthUser) => void
}

export function LoginScreen({ lang, demoEnabled, onAuthenticated }: LoginScreenProps) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [glossOpen, setGlossOpen] = useState(true)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!email.trim() || !password) return
    setSubmitting(true)
    setError('')
    try {
      const res = await login(email.trim(), password)
      setToken(res.token)
      onAuthenticated(res.token, res.user)
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? t(lang, 'invalidCredentials') : t(lang, 'loadError'))
    } finally {
      setSubmitting(false)
    }
  }

  async function handleDemo() {
    setSubmitting(true)
    setError('')
    try {
      const res = await loginDemo()
      setToken(res.token)
      onAuthenticated(res.token, { ...res.user, is_demo: true })
    } catch {
      setError(t(lang, 'loadError'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="login-screen">
      <div className="login-split">
        <section className="login-motto-pane" aria-label="Thoth Studio">
          <div className="login-brand-row">
            <span className="login-ibis" aria-hidden="true">
              <ThothIbisIcon size={24} />
            </span>
            <span className="login-brand-name">Thoth</span>
            <span className="login-brand-sub">Studio</span>
          </div>

          <blockquote className="login-quote" lang="nl">
            “Ik houd van een nieuwe{' '}
            <button
              type="button"
              className={`login-quote-token${glossOpen ? ' active' : ''}`}
              onClick={() => setGlossOpen(prev => !prev)}
            >
              taal
            </button>{' '}
            leren, elke dag een paar woorden in echte zinnen.”
          </blockquote>

          {glossOpen && (
            <div className="login-micro-gloss" aria-label="Word gloss">
              <div className="login-micro-gloss-head">
                <span className="login-micro-word" lang="nl">taal</span>
                <span className="pos-badge">noun</span>
                <span className="article-pill de">de</span>
                <span className="ipa">/taːl/</span>
              </div>
              <div className="login-micro-meaning">{t(lang, 'loginGlossMeaning')}</div>
            </div>
          )}
        </section>

        <section className="login-form-pane">
          <div className="login-card">
            <h1 className="gate-title">{t(lang, 'signInTitle')}</h1>

            {demoEnabled ? (
              <>
                {error && <p className="gate-error" role="alert">{error}</p>}
                <button type="button" className="promote-btn" onClick={handleDemo} disabled={submitting}>
                  {submitting ? t(lang, 'signingIn') : t(lang, 'tryDemo')}
                </button>
              </>
            ) : (
              <form className="gate-form" onSubmit={handleSubmit}>
                <label className="gate-field">
                  <span className="gate-label">{t(lang, 'email')}</span>
                  <input
                    className="gate-input"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    required
                  />
                </label>
                <label className="gate-field">
                  <span className="gate-label">{t(lang, 'password')}</span>
                  <input
                    className="gate-input"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    required
                  />
                </label>
                {error && <p className="gate-error" role="alert">{error}</p>}
                <button type="submit" className="promote-btn" disabled={submitting}>
                  {submitting ? t(lang, 'signingIn') : t(lang, 'signIn')}
                </button>
              </form>
            )}

            <a className="login-back-link" href="/">
              <span>{t(lang, 'app')}</span>
              <ArrowUpRightIcon />
            </a>
          </div>
        </section>
      </div>
    </div>
  )
}
