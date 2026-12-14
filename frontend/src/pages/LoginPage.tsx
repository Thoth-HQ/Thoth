import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, getHealth, login, register } from '../api/client'
import { Backdrop } from '../components/Backdrop'
import type { AuthResult } from '../types/api'

const inputStyle = 'mt-1 min-h-12 w-full rounded-sm bg-[var(--surface-glass-strong)] px-3 text-base border border-black/10 focus:border-[var(--action-primary)]'

function message(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return '邮箱或密码不正确'
    if (error.status === 409) return '该邮箱已注册'
    if (error.status === 403) return '暂不开放注册'
    if (error.status === 400) return '请检查邮箱和密码格式'
  }
  return '无法连接服务器，请稍后重试'
}

export function LoginPage({ onLogin }: { onLogin: (result: AuthResult) => void }) {
  const [allowed, setAllowed] = useState(false)
  const [joining, setJoining] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    getHealth().then(health => {
      if (current) setAllowed(health.allow_registration === true)
    }).catch(() => { if (current) setAllowed(false) })
    return () => { current = false }
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email')).trim()
    const password = String(form.get('password'))
    if (joining && Array.from(password).length < 8) {
      setError('密码至少需要 8 位字符')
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
    <main lang="zh-CN" className="safe-frame pb-[env(safe-area-inset-bottom)] isolate h-[100dvh] overflow-y-auto">
      <Backdrop variant="soft" />
      <div className="flex min-h-full flex-col items-center justify-center gap-6 p-5">
        <h1 className="flex items-center gap-3 text-4xl font-semibold"><img src="/icons/thoth-mark.png" alt="" aria-hidden="true" className="size-12 shrink-0" />Thoth</h1>
        <form className="frost flex w-full max-w-sm flex-col gap-4 rounded-lg p-5" onSubmit={submit} aria-busy={busy}>
          <div>
            <label htmlFor="email">邮箱</label>
            <input id="email" name="email" className={inputStyle} type="email" autoComplete="email" required />
          </div>
          {joining && <div>
            <label htmlFor="name">昵称（可选）</label>
            <input id="name" name="name" className={inputStyle} type="text" autoComplete="nickname" />
          </div>}
          <div>
            <label htmlFor="password">密码</label>
            <input id="password" name="password" className={inputStyle} type="password" required
              autoComplete={joining ? 'new-password' : 'current-password'} />
          </div>
          {error && <p role="alert" className="font-medium text-[var(--accent-danger)]">{error}</p>}
          <button type="submit" disabled={busy} className="min-h-12 rounded-sm bg-[var(--action-primary)] font-semibold text-white disabled:opacity-70">
            {joining ? '创建账号' : '登录'}
          </button>
          {allowed && <button type="button" className="disabled:opacity-50" disabled={busy} onClick={() => {
            setJoining(!joining)
            setError('')
          }}>{joining ? '返回登录' : '注册账号'}</button>}
        </form>
      </div>
    </main>
  )
}
