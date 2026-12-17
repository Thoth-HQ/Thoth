import { useEffect, useState } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { clearToken, getToken, onUnauthorized, setToken } from './api/client'
import { audioPlayer } from './audio/player'
import { AppShell } from './components/AppShell'
import { AudioWalkPage } from './pages/AudioWalkPage'
import { ArticleSprintPage } from './pages/ArticleSprintPage'
import { DecksPage } from './pages/DecksPage'
import { HomePage } from './pages/HomePage'
import { LearnPage } from './pages/LearnPage'
import { ReviewPage } from './pages/ReviewPage'
import { SpellingPage } from './pages/SpellingPage'
import { VerbPracticePage } from './pages/VerbPracticePage'
import { LoginPage } from './pages/LoginPage'
import { StatsPage } from './pages/StatsPage'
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

export default function App() {
  const [user, setUser] = useState(restoreSession)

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
        <Route index element={<HomePage />} />
        <Route path="decks" element={user && <DecksPage userId={user.id} />} />
        <Route path="stats" element={user && <StatsPage user={user} onLogout={signOut} />} />
        <Route path="learn" element={user && <LearnPage userId={user.id} />} />
        <Route path="review" element={user && <ReviewPage userId={user.id} />} />
        <Route path="practice/articles" element={user && <ArticleSprintPage userId={user.id} />} />
        <Route path="practice/spelling" element={user && <SpellingPage userId={user.id} />} />
        <Route path="practice/verbs" element={user && <VerbPracticePage userId={user.id} />} />
        <Route path="practice/audio" element={user && <AudioWalkPage userId={user.id} />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
