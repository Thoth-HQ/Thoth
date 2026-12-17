import { useEffect, useState } from 'react'
import { fetchCaptureImageBlob } from '../api/client'

type State = { src: string; url: string | null; failed: boolean }

export function AuthorizedImage({ src, alt, className = '' }: {
  src: string
  alt: string
  className?: string
}) {
  const [state, setState] = useState<State>({ src, url: null, failed: false })

  useEffect(() => {
    let active = true
    let objectUrl: string | null = null
    const controller = new AbortController()
    void fetchCaptureImageBlob(src, controller.signal)
      .then(blob => {
        const nextUrl = URL.createObjectURL(blob)
        if (!active) {
          URL.revokeObjectURL(nextUrl)
          return
        }
        objectUrl = nextUrl
        setState({ src, url: nextUrl, failed: false })
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return
        setState({ src, url: null, failed: true })
      })
    return () => {
      active = false
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [src])

  const activeState = state.src === src ? state : { src, url: null, failed: false }

  if (activeState.failed) {
    return (
      <div className={'grid place-items-center bg-[var(--surface-muted)] text-xs text-[var(--ink-muted)] ' + className}>
        Photo unavailable
      </div>
    )
  }

  if (!activeState.url) {
    return <div aria-hidden="true" className={'bg-[var(--surface-muted)] ' + className} />
  }

  return <img src={activeState.url} alt={alt} className={className} />
}
