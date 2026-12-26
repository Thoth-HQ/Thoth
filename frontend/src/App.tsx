import { DemoModeProvider } from './session/demoMode'
import { clearUserCaptures, pruneExpiredCaptures } from './session/captureStore'
import { useEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { clearToken, getToken, loginDemo, onUnauthorized, setToken } from './api/client'
import { audioPlayer } from './audio/player'
import { AppShell } from './components/AppShell'
import { FEATURE_MODULES } from './features/registry'
import { LoginPage } from './pages/LoginPage'
import { setCacheUser } from './session/cache'
import { clearLearnCheckpoint } from './session/learnCheckpoint'
import { clearUserPackData } from './session/packStore'
import { clearUserPreferences, setPreferencesUser, usePreferences } from './session/preferences'
import type { AuthResult, User } from './types/api'

const userKey = 'thoth.user'

function restoreUser(): User | null {
  try {
    const user = JSON.parse(localStorage.getItem(userKey) ?? 'null')
    if (getToken() && Number.isSafeInteger(user?.id) && typeof user.email === 'string' &&
        typeof user.display_name === 'string') return user
  } catch {
    return null
  }
  return null
}

function saveUser(user: User | null) {
  try {
    if (user) localStorage.setItem(userKey, JSON.stringify(user))
    else localStorage.removeItem(userKey)
  } catch {
    return
  }
}

function restoreSession() {
  const user = restoreUser()
  setCacheUser(user?.id ?? null)
  setPreferencesUser(user?.id ?? null)
  return user
}

function LegacyDecksRedirect() {
  const { search } = useLocation()
  const params = new URLSearchParams(search)
  return <Navigate to={params.get('tab') === 'plan' ? '/me' : '/library' + search} replace />
}

function LegacyStatsRedirect() {
  const { search } = useLocation()
  return <Navigate to={'/me' + search} replace />
}

export default function App() {
  const navigate = useNavigate()
  const [sessionEpoch, setSessionEpoch] = useState(0)
  const demoReentryInFlight = useRef(false)
  const [user, setUser] = useState(restoreSession)
  const { language } = usePreferences()
  useEffect(() => {
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en'
  }, [language])
  useEffect(() => { void pruneExpiredCaptures().catch(() => {}) }, [user?.id])

  function signIn({ token, user }: AuthResult) {
    clearLearnCheckpoint()
    saveUser(user)
    setToken(token)
    setCacheUser(user.id)
    setPreferencesUser(user.id)
    setUser(user)
  }

  function clearSession() {
    audioPlayer.stop()
    clearLearnCheckpoint()
    clearToken()
    saveUser(null)
    setCacheUser(null)
    setPreferencesUser(null)
  }

  function signOut() {
    const prevUserId = user?.id ?? null
    clearSession()
    setUser(null)
    if (prevUserId !== null) void clearUserPackData(prevUserId).catch(() => {})
  }

  useEffect(() => {
    const unsubscribe = onUnauthorized(async reason => {
      if (demoReentryInFlight.current) return
      if (reason !== 'demo_session_reset' || !user?.is_demo) return signOut()
      demoReentryInFlight.current = true
      try {
        clearSession()
        clearUserPreferences(user.id)
        await Promise.allSettled([clearUserPackData(user.id), clearUserCaptures(user.id)])
        const fresh = await loginDemo()
        signIn(fresh)
        setSessionEpoch(epoch => epoch + 1)
        navigate('/', { replace: true })
      } catch {
        signOut()
      } finally {
        demoReentryInFlight.current = false
      }
    })
    function syncSession(event: StorageEvent) {
      if (event.key && event.key !== userKey && event.key !== 'thoth.token') return
      audioPlayer.stop()
      const next = restoreSession()
      if (!next || next.id !== user?.id) clearLearnCheckpoint()
      setUser(next)
    }
    window.addEventListener('storage', syncSession)
    return () => {
      unsubscribe()
      window.removeEventListener('storage', syncSession)
    }
  }, [user, navigate])

  return (
    <DemoModeProvider value={Boolean(user?.is_demo)}>
      <Routes>
        <Route path="/login" element={user ? <Navigate to="/" replace /> : <LoginPage onLogin={signIn} />} />
        <Route element={user ? <AppShell key={`${user.id}:${sessionEpoch}`} /> : <Navigate to="/login" replace />}>
          {FEATURE_MODULES.map(({ id, routePath, Page }) => Page && (
            <Route key={id} path={routePath} element={user && <Page user={user} userId={user.id} onLogout={signOut} />} />
          ))}
          <Route path="/decks" element={<LegacyDecksRedirect />} />
          <Route path="/stats" element={<LegacyStatsRedirect />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </DemoModeProvider>
  )
}
