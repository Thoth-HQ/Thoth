export function createStudyTimer(now: () => number = () => Date.now()) {
  const page = typeof document === 'undefined' ? undefined : document
  let elapsed = 0
  let started = page?.hidden ? undefined : now()

  function pause() {
    if (started === undefined) return
    elapsed += Math.max(0, now() - started)
    started = undefined
  }

  function visibilityChanged() {
    if (page?.hidden) pause()
    else started ??= now()
  }

  page?.addEventListener('visibilitychange', visibilityChanged)
  return {
    readMs(): number {
      const current = started === undefined ? 0 : now() - started
      return Math.min(600_000, Math.max(0, Math.round(elapsed + current)))
    },
    reset(): void {
      elapsed = 0
      if (started !== undefined) started = now()
    },
    dispose(): void {
      page?.removeEventListener('visibilitychange', visibilityChanged)
      pause()
    },
  }
}
