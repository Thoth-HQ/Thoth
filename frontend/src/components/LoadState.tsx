import { useEffect, useState } from 'react'

export function useLoad<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T>()
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let current = true
    load().then(value => {
      if (current) setData(value)
    }).catch(() => {
      if (current) setFailed(true)
    })
    return () => { current = false }
  }, [load, revision])

  function retry() {
    setFailed(false)
    setData(undefined)
    setRevision(value => value + 1)
  }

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
