import { pruneExpiredCaptures } from './session/captureStore'
import { useEffect, useState } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { clearToken, getToken, onUnauthorized, setToken } from './api/client'
import { audioPlayer } from './audio/player'
import { AppShell } from './components/AppShell'
import { FEATURE_MODULES } from './features/registry'
import { LoginPage } from './pages/LoginPage'
import { setCacheUser } from './session/cache'
import { clearLearnCheckpoint } from './session/learnCheckpoint'
import { clearUserPackData } from './session/packStore'
import { setPreferencesUser } from './session/preferences'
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
  const [user, setUser] = useState(restoreSession)
  useEffect(() => { void pruneExpiredCaptures().catch(() => {}) }, [user?.id])

  function signIn({ token, user }: AuthResult) {
    clearLearnCheckpoint()
    saveUser(user)
    setToken(token)
    setCacheUser(user.id)
    setPreferencesUser(user.id)
    setUser(user)
  }

  function signOut() {
    const prevUserId = user?.id ?? null
    audioPlayer.stop()
    clearLearnCheckpoint()
    clearToken()
    saveUser(null)
    setCacheUser(null)
    setPreferencesUser(null)
    setUser(null)
    if (prevUserId !== null) void clearUserPackData(prevUserId)
  }

  useEffect(() => {
    const unsubscribe = onUnauthorized(signOut)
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
  }, [user?.id])

  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <LoginPage onLogin={signIn} />} />
      <Route element={user ? <AppShell key={user.id} /> : <Navigate to="/login" replace />}>
        {FEATURE_MODULES.map(({ id, routePath, Page }) => Page && (
          <Route key={id} path={routePath} element={user && <Page user={user} userId={user.id} onLogout={signOut} />} />
        ))}
        <Route path="/decks" element={<LegacyDecksRedirect />} />
        <Route path="/stats" element={<LegacyStatsRedirect />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
