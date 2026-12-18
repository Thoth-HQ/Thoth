import { useCallback, useEffect, useState, type SetStateAction } from 'react'

export function useLoad<T>(load: () => Promise<T>) {
  const [state, setState] = useState<{ load: () => Promise<T>; data: T | undefined; failed: boolean }>({
    load, data: undefined, failed: false,
  })
  const [revision, setRevision] = useState(0)

  const stale = state.load !== load
  const data = stale ? undefined : state.data
  const failed = stale ? false : state.failed

  useEffect(() => {
    let current = true
    load().then(value => {
      if (current) setState({ load, data: value, failed: false })
    }).catch(() => {
      if (current) setState({ load, data: undefined, failed: true })
    })
    return () => { current = false }
  }, [load, revision])

  const setData = useCallback((next: SetStateAction<T | undefined>) => {
    setState(prev => {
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

  return { data, setData, failed, retry }
}

export function LoadState({ failed, retry }: { failed: boolean; retry: () => void }) {
  if (!failed) return <p role="status" className="p-4 text-center text-[var(--ink-muted)]">Loading</p>
  return (
    <div role="alert" className="frost frost-strong flex items-center justify-between gap-3 rounded-md px-4 py-2 text-[var(--accent-danger)]">
      Failed to load
      <button onClick={retry} className="font-semibold underline">Retry</button>
    </div>
  )
}
