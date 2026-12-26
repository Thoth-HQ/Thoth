import { useT } from '../i18n/messages'
import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react'

export function useLoad<T>(load: () => Promise<T>) {
  const [state, setState] = useState<{ load: () => Promise<T>; data: T | undefined; failed: boolean }>({
    load, data: undefined, failed: false,
  })
  const [revision, setRevision] = useState(0)
  const latestLoad = useRef(load)
  latestLoad.current = load

  const stale = state.load !== load
  const data = stale ? undefined : state.data
  const failed = stale ? false : state.failed

  useEffect(() => {
    let current = true
    load().then(value => {
      if (current) setState({ load, data: value, failed: false })
    }).catch(() => {
      if (!current) return
      setState(prev => (prev.load === load && prev.data !== undefined ? prev : { load, data: undefined, failed: true }))
    })
    return () => { current = false }
  }, [load, revision])

  const setData = useCallback((next: SetStateAction<T | undefined>) => {
    if (latestLoad.current !== load) return
    setState(prev => {
      if (latestLoad.current !== load) return prev
      const currentData = prev.load === load ? prev.data : undefined
      const value = typeof next === 'function'
        ? (next as (previous: T | undefined) => T | undefined)(currentData)
        : next
      return { load, data: value, failed: false }
    })
  }, [load])

  const retry = useCallback(() => {
    setState({ load, data: undefined, failed: false })
    setRevision(value => value + 1)
  }, [load])

  const refresh = useCallback(() => {
    setRevision(value => value + 1)
  }, [])

  return { data, setData, failed, retry, refresh }
}

export function LoadState({ failed, retry }: { failed: boolean; retry: () => void }) {
  const t = useT()
  if (!failed) return <p role="status" className="p-4 text-center text-[var(--ink-muted)]">{t('Loading')}</p>
  return (
    <div role="alert" className="frost frost-strong flex items-center justify-between gap-3 rounded-md px-4 py-2 text-[var(--accent-danger)]">
      {t('Failed to load')}
      <button onClick={retry} className="font-semibold underline">{t('Retry')}</button>
    </div>
  )
}
