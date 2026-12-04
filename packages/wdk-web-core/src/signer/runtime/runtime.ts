// ported from REF/packages/wdk-web-core/src/signer/runtime.ts
import type {
  EncryptedSeedStore,
  SeedFormat,
  SupportReport,
  createPasskey,
  detectPasskeySupport,
  getPrfOutput,
} from '@space-uy/wdk-web-passkey'
import {
  DEFAULT_RESOLVED_LOCALE,
  isFromOrigin,
  matchLocale,
  parseHostToSignerWithId,
  type HostToSigner,
  type ResolvedLocale,
  type SeedSource,
  type SignerToHost,
} from '../../protocol/index.js'
import type { SignerPolicies } from '../policies.js'
import type { Presenter } from '../presenter.js'
import {
  CONFIRM_TIMEOUT_REASON,
  GENERIC_REASON,
  PRESEND_TIMEOUT_REASON,
  SignerFailure,
  type Failure,
  ignoreErrors,
  toFailure,
} from '../reasons.js'
import type { AssetDisplay, SignerUi } from '../ui-port.js'
import { offlineNetwork, type NetworkConfig } from '../wallet/network.js'
import type {
  generateMnemonic,
  predictSafeAddress,
  waitForUserOperation,
  withOwner,
  withSafeAccount,
} from '../wallet/wdk-account.js'
import { CLOSE_DELAY_MS, handleCreate } from './create.js'
import { handleExecute } from './execute.js'
import { handleReveal, startPhrase, type PhraseHandle } from './reveal.js'
import { handleSignMessage } from './sign-message.js'

export type SignerRuntimeDeps = {
  hostOrigin: string
  rpId: string
  rpName: string
  seedFormat: SeedFormat
  // null = no-network mode: create and sign only.
  network: NetworkConfig | null
  // D23: required (a positive integer) when network is null, and then used for
  // offlineNetwork(chainId); must equal network.chainId when both are given.
  chainId?: number
  policies: SignerPolicies
  present?: Presenter
  asset: AssetDisplay
  // A cached(source, store) seedSource is read layer by layer: a stored seed
  // that fails is retried from the source, and the store is written only with
  // a seed that opened the expected wallet.
  seedSource: SeedSource
  // Where create stores the new encrypted seed.
  seedStore?: EncryptedSeedStore
  ui: SignerUi
  mode: 'iframe' | 'create-popup'
  target: {
    postMessage(message: SignerToHost, targetOrigin: string): void
  } | null
  closeWindow?: () => void
  // How long the recovery phrase stays on screen. Default 3 minutes.
  revealTimeoutMs?: number
  passkey: {
    detect: typeof detectPasskeySupport
    create: typeof createPasskey
    getPrf: typeof getPrfOutput
  }
  wallet: {
    generateMnemonic: typeof generateMnemonic
    withOwner: typeof withOwner
    withSafeAccount: typeof withSafeAccount
    predictSafeAddress: typeof predictSafeAddress
    waitForUserOperation: typeof waitForUserOperation
  }
}

export type Post = (message: SignerToHost) => void

// What every flow gets. `network` is the resolved one: offlineNetwork(chainId)
// in no-network mode.
export type BaseContext = {
  deps: SignerRuntimeDeps
  network: NetworkConfig
  canExecute: boolean
  locale: ResolvedLocale
  post: Post
  // True once stop() ran: nothing may be stored, saved or posted after it.
  stopped(): boolean
}

// Every await of a request that acts on an existing wallet goes through the
// flow: a host cancel ends it at once (the pending work is left behind and its
// result dropped), and so does the deadline before the point of no return.
export type Flow = {
  check(): void
  race<T>(work: Promise<T>): Promise<T>
  guard<T>(work: Promise<T>): Promise<T>
  // Asks the user, giving up after CONFIRM_TIMEOUT_MS.
  ask(prompt: () => Promise<'confirm' | 'cancel'>): Promise<'confirm' | 'cancel'>
  // From here the operation may leave the signer: a cancel is ignored and the
  // deadline stops.
  commit(): void
}

export type FlowContext = BaseContext & {
  flow: Flow
  // Called once execute-sent is posted: the signer is free for the next
  // request while the status wait carries on detached.
  released?(): void
  // False once a newer request started (or after stop()): a detached status
  // wait then stays off the UI.
  ownsScreen?(): boolean
}

export const DEFAULT_REVEAL_TIMEOUT_MS = 180_000
// How long a confirm screen waits for an answer, and how long a request may
// take before its point of no return. Past either, the request is cancelled.
export const CONFIRM_TIMEOUT_MS = 120_000
export const PRESEND_TIMEOUT_MS = 300_000

type Rejection = Pick<Failure, 'code' | 'reason'>

const BUSY: Rejection = { code: 'failed', reason: 'busy' }
const INVALID: Rejection = { code: 'invalid-request', reason: 'invalid request' }

type Control = {
  cancelled: boolean
  committed: boolean
  abort(): void
}

// Thrown when the host cancelled; the runtime knows and stays silent.
class RequestCancelled extends Error {
  constructor() {
    super('cancelled by the host')
    this.name = 'RequestCancelled'
  }
}

const noop = (): void => undefined

function timeoutAfter(
  ms: number,
  failure: SignerFailure
): { promise: Promise<never>; fired(): boolean; clear(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  let fired = false
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      fired = true
      reject(failure)
    }, ms)
  })
  promise.catch(noop)
  return { promise, fired: () => fired, clear: () => clearTimeout(timer) }
}

function createFlow(control: Control): Flow & { stop(): void } {
  const failure = new SignerFailure('cancelled', PRESEND_TIMEOUT_REASON)
  const deadline = timeoutAfter(PRESEND_TIMEOUT_MS, failure)
  let abortFlow: (reason: unknown) => void = noop
  const aborted = new Promise<never>((_, reject) => {
    abortFlow = reject
  })
  aborted.catch(noop)
  control.abort = () => {
    deadline.clear()
    abortFlow(new RequestCancelled())
  }
  const check = (): void => {
    if (control.cancelled) throw new RequestCancelled()
    if (deadline.fired()) throw failure
  }
  const race = <T>(work: Promise<T>): Promise<T> =>
    Promise.race([work, deadline.promise, aborted])
  return {
    check,
    race,
    async guard(work) {
      const value = await race(work)
      check()
      return value
    },
    async ask(prompt) {
      const timeout = timeoutAfter(
        CONFIRM_TIMEOUT_MS,
        new SignerFailure('cancelled', CONFIRM_TIMEOUT_REASON)
      )
      try {
        const answer = await race(
          Promise.race([Promise.resolve().then(prompt), timeout.promise])
        )
        check()
        return answer
      } finally {
        timeout.clear()
      }
    },
    commit() {
      check()
      control.committed = true
      deadline.clear()
    },
    stop: deadline.clear,
  }
}

function exactOrigin(hostOrigin: string): string | null {
  try {
    const origin = new URL(hostOrigin).origin
    return origin === 'null' ? null : origin
  } catch {
    return null
  }
}

// D23: in no-network mode the chain comes from deps.chainId.
function resolveNetwork(deps: SignerRuntimeDeps): NetworkConfig {
  const { chainId } = deps
  const valid =
    typeof chainId === 'number' && Number.isSafeInteger(chainId) && chainId > 0
  if (deps.network === null) {
    if (!valid) {
      throw new TypeError(
        'chainId must be a positive integer when network is null'
      )
    }
    return offlineNetwork(chainId)
  }
  if (chainId !== undefined && chainId !== deps.network.chainId) {
    throw new TypeError('chainId must equal network.chainId')
  }
  return deps.network
}

async function detectSupport(deps: SignerRuntimeDeps): Promise<SupportReport> {
  try {
    return await deps.passkey.detect()
  } catch {
    return { supported: false, reason: 'no-webauthn' }
  }
}

type WindowLike = Pick<Window, 'addEventListener' | 'removeEventListener'>
type DocumentLike = Pick<
  Document,
  'addEventListener' | 'removeEventListener' | 'visibilityState'
>

type WalletRequest = Exclude<
  HostToSigner,
  { type: 'create-context' } | { type: 'cancel-request' }
>

type Active = { id: string | null; control: Control }

// Listens on the global window (and document, for visibilitychange) for host
// messages. Throws when the configuration breaks D23.
export function startSignerRuntime(deps: SignerRuntimeDeps): {
  stop(): void
} {
  const network = resolveNetwork(deps)
  const canExecute = deps.network !== null
  const targetOrigin = exactOrigin(deps.hostOrigin)
  const revealTimeoutMs = deps.revealTimeoutMs ?? DEFAULT_REVEAL_TIMEOUT_MS
  const win = globalThis as unknown as WindowLike
  const doc: DocumentLike | null =
    typeof document === 'undefined' ? null : document
  let stopped = false
  let busy = false
  // The request that owns `busy`; null once it ended or was cancelled.
  let inFlight: Active | null = null
  // Counts wallet requests: a request owns the screen until a newer one starts.
  let latestRequest = 0
  // The recovery phrase on screen, if any.
  let phrase: { id: string; handle: PhraseHandle } | null = null
  let created = false
  let closeTimer: ReturnType<typeof setTimeout> | undefined

  // Never posts to '*': without an exact origin nothing leaves the signer.
  const post: Post = (message) => {
    if (stopped || deps.target === null || targetOrigin === null) return
    try {
      deps.target.postMessage(message, targetOrigin)
    } catch {
      // The target window may be gone; there is nobody to tell.
    }
  }

  const support = detectSupport(deps)
  void support.then((report) => {
    if (report.supported) {
      ignoreErrors(() => deps.ui.showIdle())
      post({
        v: 1,
        type: 'ready',
        supported: true,
        chainId: network.chainId,
        canExecute,
      })
      return
    }
    ignoreErrors(() => deps.ui.showUnsupported(report.reason))
    post({
      v: 1,
      type: 'ready',
      supported: false,
      reason: report.reason,
      chainId: network.chainId,
      canExecute,
    })
  })

  const postRejected = (failure: Rejection, id?: string): void => {
    post({
      v: 1,
      type: 'rejected',
      ...(id !== undefined && { id }),
      code: failure.code,
      reason: failure.reason,
    })
  }

  // Only the request that owns the screen touches it, so a busy or invalid
  // answer never replaces what the user is looking at.
  const failRequest = (error: unknown, id?: string): void => {
    const failure = toFailure(error)
    postRejected(failure, id)
    ignoreErrors(() =>
      failure.code === 'cancelled'
        ? deps.ui.showIdle()
        : deps.ui.showError({
            kind: failure.kind,
            ...(failure.text !== undefined && { text: failure.text }),
          })
    )
  }

  // Runs before any screen of a request, so the whole request uses one language.
  const selectLocale = (requested: string | undefined): ResolvedLocale => {
    const locale = matchLocale(requested) ?? DEFAULT_RESOLVED_LOCALE
    ignoreErrors(() => deps.ui.setLocale(locale))
    return locale
  }

  const requireSupport = async (): Promise<void> => {
    if ((await support).supported) return
    throw new SignerFailure('unsupported', 'passkeys are not supported here')
  }

  const baseContext = (locale: ResolvedLocale): BaseContext => ({
    deps,
    network,
    canExecute,
    locale,
    post,
    stopped: () => stopped,
  })

  // Ends the phrase on screen. The host cancelling it hears nothing more; any
  // other end tells the host the phrase was shown.
  const endPhrase = (
    reason: 'host' | 'replaced' | 'hidden' | 'stopped'
  ): void => {
    phrase?.handle.end(reason)
  }

  const showPhrase = (id: string, words: readonly string[]): void => {
    const current = {
      id,
      handle: startPhrase({
        ui: deps.ui,
        words,
        timeoutMs: revealTimeoutMs,
        onEnd: (reason) => {
          if (phrase === current) phrase = null
          if (reason === 'host' || reason === 'stopped') return
          if (reason === 'error') {
            failRequest(new SignerFailure('failed', GENERIC_REASON), id)
            return
          }
          post({ v: 1, type: 'revealed', id })
          if (reason !== 'replaced') ignoreErrors(() => deps.ui.showIdle())
        },
      }),
    }
    phrase = current
  }

  const runCreate = async (
    req: Extract<HostToSigner, { type: 'create-context' }>
  ): Promise<void> => {
    busy = true
    try {
      const locale = selectLocale(req.locale)
      await requireSupport()
      await handleCreate(req, baseContext(locale))
      created = true
      if (stopped) return
      closeTimer = setTimeout(() => deps.closeWindow?.(), CLOSE_DELAY_MS)
    } catch (error) {
      failRequest(error)
    } finally {
      busy = false
    }
  }

  const runWalletRequest = async (req: WalletRequest): Promise<void> => {
    const control: Control = { cancelled: false, committed: false, abort: noop }
    const active: Active = { id: req.id, control }
    const mine = ++latestRequest
    inFlight = active
    busy = true
    const flow = createFlow(control)
    try {
      const locale = selectLocale(req.locale)
      await flow.guard(requireSupport())
      const release = (): void => {
        if (inFlight === active) {
          inFlight = null
          busy = false
        }
      }
      const ctx: FlowContext = {
        ...baseContext(locale),
        flow,
        released: release,
        ownsScreen: () => !stopped && mine === latestRequest,
      }
      if (req.type === 'execute-request') await handleExecute(req, ctx)
      else if (req.type === 'sign-message-request') {
        await handleSignMessage(req, ctx)
      } else {
        await handleReveal(req, ctx, (words) => showPhrase(req.id, words))
      }
    } catch (error) {
      // The host already settled a cancelled request: nothing to answer.
      if (!control.cancelled) failRequest(error, req.id)
    } finally {
      flow.stop()
      // A cancelled handler can end after the next request took over.
      if (inFlight === active) {
        inFlight = null
        busy = false
      }
    }
  }

  // Frees the signer at once; the old handler ends at once. Once a request
  // passed its point of no return (sendCalls started) it is not cancelled.
  const cancelActive = (id: string | undefined): boolean => {
    const active = inFlight
    if (active === null || active.control.committed) return false
    if (id !== undefined && active.id !== id) return false
    active.control.cancelled = true
    active.control.abort()
    inFlight = null
    busy = false
    return true
  }

  const onCancel = (id: string | undefined): void => {
    if (id === undefined) {
      // The host closed the dialog: wipe everything and drop what waits.
      endPhrase('host')
      ignoreErrors(() => deps.ui.wipe())
      const idle = cancelActive(undefined) || inFlight === null
      if (idle) ignoreErrors(() => deps.ui.showIdle())
      return
    }
    if (phrase?.id === id) {
      endPhrase('host')
      ignoreErrors(() => deps.ui.showIdle())
      return
    }
    if (cancelActive(id)) ignoreErrors(() => deps.ui.showIdle())
  }

  const onMessage = (event: MessageEvent): void => {
    if (stopped || !isFromOrigin(event, deps.hostOrigin)) return
    const source: unknown = event.source
    if (deps.target === null || source !== deps.target) return
    const parsed = parseHostToSignerWithId(event.data)
    if (parsed === null) return

    if ('invalidId' in parsed) {
      if (deps.mode !== 'iframe') return
      // Any new request ends a phrase on screen, a malformed one too.
      endPhrase('replaced')
      postRejected(INVALID, parsed.invalidId)
      return
    }
    const message = parsed.ok
    if (message.type === 'cancel-request') {
      if (deps.mode === 'iframe') onCancel(message.id)
      return
    }
    if (message.type === 'create-context') {
      if (deps.mode === 'iframe') endPhrase('replaced')
      if (deps.mode !== 'create-popup' || created) return
      if (busy) return postRejected(BUSY)
      void runCreate(message)
      return
    }
    if (deps.mode !== 'iframe') return
    // Any new request ends a phrase on screen first.
    endPhrase('replaced')
    if (busy) return postRejected(BUSY, message.id)
    void runWalletRequest(message)
  }

  const onVisibility = (): void => {
    if (doc?.visibilityState === 'hidden') endPhrase('hidden')
  }

  win.addEventListener('message', onMessage)
  doc?.addEventListener('visibilitychange', onVisibility)
  return {
    stop() {
      if (stopped) return
      endPhrase('stopped')
      // A request before its point of no return ends here, silently: a
      // confirm or a passkey answer after stop() must not send or sign.
      cancelActive(undefined)
      stopped = true
      win.removeEventListener('message', onMessage)
      doc?.removeEventListener('visibilitychange', onVisibility)
      clearTimeout(closeTimer)
    },
  }
}
