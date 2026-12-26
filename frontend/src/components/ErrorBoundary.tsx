import { translate } from '../i18n/messages'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Backdrop } from './Backdrop'

type Props = {
  children: ReactNode
  variant?: 'fullscreen' | 'inline'
  resetKey?: string
  onReload?: () => void
  onHome?: () => void
  onError?: (error: Error, info: ErrorInfo) => void
}

type State = {
  hasError: boolean
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false }

  static getDerivedStateFromError(): State {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error, info)
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false })
    }
  }

  private reset = () => {
    this.setState({ hasError: false })
  }

  private reload = () => {
    if (this.props.onReload) this.props.onReload()
    else window.location.reload()
  }

  private goHome = () => {
    if (this.props.onHome) this.props.onHome()
    else window.location.assign('/')
  }

  render() {
    if (!this.state.hasError) return this.props.children

    const variant = this.props.variant ?? 'fullscreen'
    const Heading = variant === 'fullscreen' ? 'h1' : 'h2'

    const card = (
      <section role="alert" className="frost frost-strong flex w-full max-w-sm flex-col items-center gap-4 rounded-lg p-6 text-center">
        <Heading className="text-xl font-semibold text-[var(--ink)]">{translate('This screen could not load')}</Heading>
        <div className="grid w-full grid-cols-2 gap-3">
          {variant === 'fullscreen' ? (
            <>
              <button type="button" onClick={this.reload}
                className="min-h-[44px] rounded-sm bg-[var(--action-primary)] px-4 font-semibold text-white">
                {translate('Reload')}
              </button>
              <button type="button" onClick={this.goHome}
                className="min-h-[44px] rounded-sm border border-black/10 bg-white/75 px-4 font-medium text-[var(--ink)]">
                {translate('Home')}
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={this.reset}
                className="min-h-[44px] rounded-sm bg-[var(--action-primary)] px-4 font-semibold text-white">
                {translate('Try again')}
              </button>
              <button type="button" onClick={this.reload}
                className="min-h-[44px] rounded-sm border border-black/10 bg-white/75 px-4 font-medium text-[var(--ink)]">
                {translate('Reload')}
              </button>
            </>
          )}
        </div>
      </section>
    )

    if (variant === 'inline') {
      return <div className="my-auto flex w-full flex-col items-center self-center py-6">{card}</div>
    }

    return (
      <main className="safe-frame pb-[env(safe-area-inset-bottom)] isolate h-[100dvh] overflow-y-auto">
        <Backdrop variant="soft" />
        <div className="flex min-h-full items-center justify-center p-5">{card}</div>
      </main>
    )
  }
}
