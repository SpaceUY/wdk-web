import type { ResolvedLocale } from '../protocol/index.js'
import type { ConfirmView } from './presenter.js'

export type AssetDisplay = { address: string; symbol: string; decimals: number }

export type ErrorKind =
  | 'generic'
  | 'wrong-wallet'
  | 'unsupported'
  | 'session-expired'
  | 'no-backup'
  | 'denied'
  | 'misconfigured'

export type ResultStatus =
  'created' | 'sent' | 'confirmed' | 'failed' | 'timeout' | 'signed'

export type SignerUi = {
  setLocale(locale: ResolvedLocale): void
  showIdle(): void
  showUnsupported(reason: string): void
  showCreate(input: { label: string }): Promise<'confirm' | 'cancel'>
  showConfirm(input: { view: ConfirmView }): Promise<'confirm' | 'cancel'>
  showWorking(input: { step: 'create' | 'open' | 'send' | 'sign' }): void
  showResult(input: { status: ResultStatus; detail?: string }): void
  showError(input: { kind: ErrorKind; text?: string }): void
  showRevealIntro(): Promise<'confirm' | 'cancel'>
  // Resolves on "I wrote them down".
  showPhrase(input: {
    words: readonly string[]
    expiresInMs: number
  }): Promise<'done'>
  // Removes anything sensitive from the DOM immediately.
  wipe(): void
}
