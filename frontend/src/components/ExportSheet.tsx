import { useT, localizeLabel } from '../i18n/messages'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { getUserExport } from '../api/client'
import { buildExportFile, countExportItems, downloadExportFile } from '../session/exportData'
import type { ExportFormat, ExportScope } from '../types/api'
import { Icon } from './Icons'

const scopes: readonly [ExportScope, string][] = [
  ['all', 'All'],
  ['favorites', 'Favorites'],
  ['learned', 'Learned'],
  ['mastered', 'Mastered'],
  ['notes', 'Notes'],
  ['sentences', 'Sentences'],
]

const formats: readonly [ExportFormat, string][] = [
  ['markdown', 'Markdown'],
  ['csv', 'CSV'],
  ['anki-tsv', 'Anki TSV'],
]

type Props = {
  defaultScope?: ExportScope
  onClose: () => void
}

export function ExportSheet({ defaultScope = 'all', onClose }: Props) {
  return <Dialog key={defaultScope} defaultScope={defaultScope} onClose={onClose} />
}

function Dialog({ defaultScope, onClose }: { defaultScope: ExportScope; onClose: () => void }) {
  const t = useT()
  const ref = useRef<HTMLDialogElement>(null)
  const title = useId()
  const closed = useRef(false)
  const active = useRef(true)
  const [scope, setScope] = useState<ExportScope>(defaultScope)
  const [format, setFormat] = useState<ExportFormat>('markdown')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [status, setStatus] = useState('')

  const close = useCallback(() => {
    if (closed.current) return
    closed.current = true
    onClose()
  }, [onClose])

  useEffect(() => {
    active.current = true
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = ref.current!
    if (dialog.showModal) dialog.showModal()
    else dialog.open = true
    dialog.querySelector('button')?.focus()
    return () => {
      active.current = false
      dialog.close?.()
      previous?.focus?.()
    }
  }, [])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [close])

  function chooseScope(next: ExportScope) {
    setScope(next)
    setError(false)
    setStatus('')
  }

  function chooseFormat(next: ExportFormat) {
    setFormat(next)
    setError(false)
    setStatus('')
  }

  async function download() {
    if (busy) return
    setBusy(true)
    setError(false)
    setStatus('')
    try {
      const data = await getUserExport(scope)
      if (!active.current) return
      const count = countExportItems(data)
      if (count === 0) {
        setStatus(t('Nothing to export in this scope'))
        return
      }
      downloadExportFile(buildExportFile(data, format))
      setStatus(data.truncated
        ? t(count === 1 ? 'Exported first {0} item' : 'Exported first {0} items', count)
        : t(count === 1 ? 'Exported {0} item' : 'Exported {0} items', count))
    } catch {
      if (active.current) setError(true)
    } finally {
      if (active.current) setBusy(false)
    }
  }

  return (
    <dialog role="dialog" aria-modal="true" aria-labelledby={title} ref={ref}
      onCancel={event => {
        event.preventDefault()
        close()
      }}
      onClick={event => {
        if (event.target === event.currentTarget) close()
      }}
      className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none bg-transparent text-[var(--ink)] backdrop:bg-black/25">
      <section className="frost frost-strong absolute inset-x-0 bottom-0 z-10 mx-auto flex max-h-[82dvh] max-w-2xl flex-col gap-4 rounded-t-lg p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
        <div aria-hidden="true" className="mx-auto h-1 w-10 shrink-0 rounded-pill bg-black/15" />
        <header className="flex items-center justify-between gap-3">
          <h2 id={title} className="text-lg font-semibold">{t('Export data')}</h2>
          <button type="button" aria-label={t('Close')} onClick={close} className="grid place-items-center text-[var(--ink-muted)]">
            <Icon name="close" />
          </button>
        </header>
        <div className="flex flex-col gap-4 overflow-y-auto overscroll-contain">
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium text-[var(--ink-muted)]">{t('Scope')}</p>
            <div role="group" aria-label={t('Export scope')} className="flex flex-wrap gap-2">
              {scopes.map(([key, label]) => (
                <button key={key} type="button" aria-pressed={scope === key} onClick={() => chooseScope(key)}
                  className={'min-h-[44px] rounded-pill px-3.5 text-sm font-medium transition-colors ' +
                    (scope === key
                      ? 'bg-[var(--action-primary)] text-white'
                      : 'border border-black/10 bg-white/75 text-[var(--ink)]')}>
                  {localizeLabel(label)}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium text-[var(--ink-muted)]">{t('Format')}</p>
            <div role="group" aria-label={t('Export format')} className="grid grid-cols-3 gap-1 rounded-pill bg-[var(--surface-muted)] p-1">
              {formats.map(([key, label]) => (
                <button key={key} type="button" aria-pressed={format === key} onClick={() => chooseFormat(key)}
                  className="rounded-pill px-3 text-sm text-[var(--ink-muted)] transition-colors aria-pressed:bg-[var(--surface-card)] aria-pressed:font-semibold aria-pressed:text-[var(--ink)] aria-pressed:shadow-xs">
                  {localizeLabel(label)}
                </button>
              ))}
            </div>
          </div>
          {error && <p role="alert" className="text-sm text-[var(--accent-danger)]">{t('Export failed. Try again.')}</p>}
          {status && (
            <p role="status" className={'text-sm font-medium ' +
              (status.startsWith(t('Exported')) ? 'text-[var(--accent-teal-ink)]' : 'text-[var(--ink-muted)]')}>
              {status}
            </p>
          )}
        </div>
        <button type="button" disabled={busy} onClick={() => void download()}
          className="min-h-12 w-full shrink-0 rounded-md bg-[var(--action-primary)] px-4 font-semibold text-white disabled:opacity-60">
          {busy ? t('Downloading') : t('Download')}
        </button>
      </section>
    </dialog>
  )
}
