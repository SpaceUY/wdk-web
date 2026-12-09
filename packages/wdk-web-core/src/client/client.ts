import {
  DEFAULT_RESOLVED_LOCALE,
  PROTOCOL_VERSION,
  isFromOrigin,
  matchLocale,
  parseHostToSigner,
  parseSignerToHost,
  type Call,
  type HostToSigner,
  type RejectedCode,
  type SignerToHost,
} from '../protocol/index.js'
import { WdkWebError, type WdkWebErrorCode } from './errors.js'

export type WdkWebOptions = {
  signerOrigin: string
  // The app's name, for the signer frame's title and the dialog's label
  // ("Example" → "Example Signer").
  name?: string
  createTimeoutMs?: number
}

export type CreatedWallet = {
  safeAddress: string
  ownerAddress: string
  ownerSignature: string
  nonce: string
  encryptedSeed: string
}

// Where the signer gets the encrypted seed: passed in, or downloaded by the
// signer with an access token. The token is asked for only when a request is
// about to be posted.
export type SeedInput = {
  encryptedSeed?: string
  getAccessToken?: () => Promise<string>
}

export type ExecuteResult = {
  userOpHash: string
  status: 'confirmed' | 'failed' | 'timeout' | 'pending'
  txHash?: string
}

export type ReadyInfo = {
  supported: boolean
  reason?: string
  chainId: number
  canExecute: boolean
}

export type SignedMessage = {
  signature: string
  ownerAddress: string
  safeAddress: string
}

export type WdkWeb = {
  ready: Promise<ReadyInfo>
  createWallet(input: {
    label: string
    getChallenge: () => Promise<{ message: string; nonce: string }>
    // Asked for once the popup is ready; the signer sends it with the new
    // wallet's first backup upload.
    getAccessToken?: () => Promise<string>
    locale?: string
  }): Promise<CreatedWallet>
  execute(
    input: SeedInput & {
      calls: Call[]
      expectedAddress: string
      attestation?: string
      locale?: string
    }
  ): Promise<ExecuteResult>
  signMessage(
    input: SeedInput & {
      message: string
      expectedAddress: string
      locale?: string
    }
  ): Promise<SignedMessage>
  revealRecoveryPhrase(
    input: SeedInput & { expectedAddress: string; locale?: string }
  ): Promise<void>
  sendTransfer(
    input: SeedInput & {
      token: string
      to: string
      amount: bigint
      expectedAddress: string
      locale?: string
    }
  ): Promise<ExecuteResult>
  destroy(): void
}

const DEFAULT_CREATE_TIMEOUT_MS = 300_000
const MIN_CREATE_TIMEOUT_MS = 1_000
const MAX_CREATE_TIMEOUT_MS = 1_800_000
// How long a dialog request waits for the signer's `ready` before giving up.
const READY_TIMEOUT_MS = 30_000
const POPUP_POLL_MS = 500
const POPUP_NAME = 'wdk-signer'
const POPUP_FEATURES = 'popup,width=460,height=680'
const DEFAULT_TITLE = 'Signer'
const MAX_NAME = 64
// How long the signer's "signed" screen stays up before the dialog closes.
const SIGNED_SCREEN_MS = 1500

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
// transfer(address,uint256)
const TRANSFER_SELECTOR = '0xa9059cbb'
const UINT256_MAX = (1n << 256n) - 1n

const REJECTED_TO_ERROR: Record<RejectedCode, WdkWebErrorCode> = {
  cancelled: 'rejected',
  'denied-by-policy': 'denied',
  'wrong-wallet': 'wrong-wallet',
  'invalid-request': 'invalid-request',
  unsupported: 'unsupported',
  'seed-unavailable': 'seed-unavailable',
  failed: 'failed',
}

type Settler<T> = {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: WdkWebError): void
}

function createSettler<T>(): Settler<T> {
  let settled = false
  let resolvePromise: (value: T) => void = () => undefined
  let rejectPromise: (error: WdkWebError) => void = () => undefined
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  })
  return {
    promise,
    resolve(value) {
      if (settled) return
      settled = true
      resolvePromise(value)
    },
    reject(error) {
      if (settled) return
      settled = true
      rejectPromise(error)
    },
  }
}

type DialogResults = {
  execute: ExecuteResult
  sign: SignedMessage
  reveal: void
}

type DialogKind = keyof DialogResults

// A request shown in the dialog. `id` is set once it was posted to the signer;
// `userOpHash` once the signer reported the operation as sent.
type DialogRequest = {
  [K in DialogKind]: {
    kind: K
    settler: Settler<DialogResults[K]>
    id: string | null
    userOpHash: string | null
  }
}[DialogKind]

type PendingCreate = {
  settler: Settler<CreatedWallet>
  popup: Window
  label: string
  locale: string | undefined
  getChallenge: () => Promise<{ message: string; nonce: string }>
  getAccessToken: (() => Promise<string>) | undefined
  contextSent: boolean
  closedSeen: boolean
  pollId: ReturnType<typeof setInterval>
  timeoutId: ReturnType<typeof setTimeout>
}

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalidRequest(): WdkWebError {
  return new WdkWebError('invalid-request', 'invalid request')
}

function rejectionError(
  message: Extract<SignerToHost, { type: 'rejected' }>
): WdkWebError {
  return new WdkWebError(REJECTED_TO_ERROR[message.code], message.reason)
}

function toWdkWebError(error: unknown): WdkWebError {
  if (error instanceof WdkWebError) return error
  return new WdkWebError('failed', 'unexpected client error')
}

function newRequestId(): string {
  return crypto.randomUUID().replaceAll('-', '')
}

function parseSignerOrigin(value: unknown): string {
  try {
    const origin = new URL(value as string).origin
    if (origin !== 'null') return origin
  } catch {
    // Falls through to the fixed error below.
  }
  throw new WdkWebError('failed', 'invalid signer origin')
}

// A finite number inside the allowed range, or the default: an out-of-range
// value would make setTimeout fire at once or after a wrapped delay.
function resolveCreateTimeout(value: unknown): number {
  if (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_CREATE_TIMEOUT_MS &&
    value <= MAX_CREATE_TIMEOUT_MS
  ) {
    return value
  }
  return DEFAULT_CREATE_TIMEOUT_MS
}

function requireBody(): HTMLElement {
  const body = typeof document === 'undefined' ? null : document.body
  if (!body) throw new WdkWebError('failed', 'document body is not available')
  return body
}

function signerTitle(name: unknown): string {
  if (typeof name !== 'string') return DEFAULT_TITLE
  const trimmed = name.trim()
  if (trimmed === '' || trimmed.length > MAX_NAME) return DEFAULT_TITLE
  return `${trimmed} ${DEFAULT_TITLE}`
}

// ABI encoding of transfer(to, amount): the selector, then each argument
// left-padded to 32 bytes.
function encodeTransfer(to: unknown, amount: unknown): string | null {
  if (typeof to !== 'string' || !ADDRESS.test(to)) return null
  if (typeof amount !== 'bigint' || amount < 0n || amount > UINT256_MAX) {
    return null
  }
  return (
    TRANSFER_SELECTOR +
    to.slice(2).toLowerCase().padStart(64, '0') +
    amount.toString(16).padStart(64, '0')
  )
}

export function createWdkWeb(options: WdkWebOptions): WdkWeb {
  const signerOrigin = parseSignerOrigin(options?.signerOrigin)
  const body = requireBody()
  const createTimeoutMs = resolveCreateTimeout(options.createTimeoutMs)
  const defaultTag = DEFAULT_RESOLVED_LOCALE.tag
  const title = signerTitle(options.name)

  const dialog = document.createElement('dialog')
  dialog.setAttribute('aria-label', title)
  dialog.style.padding = '0'
  dialog.style.border = '0'
  // The dialog and its iframe agree in size at any viewport: the browser's
  // own cap on a dialog is smaller than the viewport and would clip the iframe.
  dialog.style.width = 'min(480px, 100vw)'
  // vh first: a browser without dvh drops the second line and keeps this one.
  dialog.style.height = 'min(720px, 100vh)'
  dialog.style.height = 'min(720px, 100dvh)'
  dialog.style.maxWidth = '100vw'
  dialog.style.maxHeight = '100vh'
  dialog.style.maxHeight = '100dvh'
  dialog.style.overflow = 'hidden'
  const frame = document.createElement('iframe')
  frame.title = title
  frame.src = `${signerOrigin}/?lang=${defaultTag}`
  frame.setAttribute(
    'allow',
    `publickey-credentials-get ${signerOrigin}; publickey-credentials-create ${signerOrigin}`
  )
  frame.style.border = '0'
  frame.style.display = 'block'
  frame.style.width = '100%'
  frame.style.height = '100%'
  dialog.append(frame)
  body.append(dialog)

  const ready = createSettler<ReadyInfo>()
  // The public promise rejects on destroy; this keeps an unobserved one quiet.
  ready.promise.catch(() => undefined)
  let current: DialogRequest | null = null
  let pendingCreate: PendingCreate | null = null
  // True from the moment this client closes the dialog until it shows it
  // again. The close event fires later, from a queued task: by then the
  // dialog may already show the next request, or the next request may still
  // be waiting for its token. Neither is the user backing out.
  let closedByClient = false
  let closeTimer: ReturnType<typeof setTimeout> | null = null
  let destroyed = false

  function clearCloseTimer(): void {
    if (closeTimer === null) return
    clearTimeout(closeTimer)
    closeTimer = null
  }

  function showDialog(): void {
    clearCloseTimer()
    closedByClient = false
    if (!dialog.open) dialog.showModal()
  }

  function hideDialog(): void {
    clearCloseTimer()
    if (!dialog.open) return
    closedByClient = true
    dialog.close()
  }

  function hideDialogSoon(): void {
    clearCloseTimer()
    closeTimer = setTimeout(() => {
      closeTimer = null
      if (current === null) hideDialog()
    }, SIGNED_SCREEN_MS)
  }

  function postToSigner(target: Window | null, message: HostToSigner): void {
    if (!target) throw new WdkWebError('failed', 'signer window unavailable')
    target.postMessage(message, signerOrigin)
  }

  // Best effort: the frame may be gone, and then there is nothing to cancel.
  function postToFrame(message: HostToSigner): void {
    try {
      postToSigner(frame.contentWindow, message)
    } catch {
      // Nothing left to tell.
    }
  }

  // Tells the signer to wipe whatever it shows and drop any request waiting
  // on a passkey prompt.
  function wipeSigner(): void {
    postToFrame({ v: PROTOCOL_VERSION, type: 'cancel-request' })
  }

  function failRequest(request: DialogRequest, error: WdkWebError): void {
    if (current === request) {
      current = null
      hideDialog()
    }
    request.settler.reject(error)
  }

  // Once execute-sent arrived the operation left, so the caller gets its hash
  // with status pending rather than an error.
  function endRequest(request: DialogRequest, error: WdkWebError): void {
    if (request.kind === 'execute' && request.userOpHash !== null) {
      request.settler.resolve({
        userOpHash: request.userOpHash,
        status: 'pending',
      })
      return
    }
    request.settler.reject(error)
  }

  // The dialog went away (closed or replaced) while a request that was posted
  // had not reported execute-sent: the signer may still have sent it, so the
  // caller must not read this as "not sent". Anything else is a plain
  // rejection.
  function interruptedError(
    request: DialogRequest,
    rejection: WdkWebError
  ): WdkWebError {
    if (
      request.kind === 'execute' &&
      request.id !== null &&
      request.userOpHash === null
    ) {
      return new WdkWebError(
        'failed',
        'the dialog closed while the operation was being sent: it may have been sent'
      )
    }
    return rejection
  }

  // A new request replaces the pending one without closing the dialog:
  // closing would queue a close event that lands on the new request.
  function replaceRequest(previous: DialogRequest): void {
    if (previous.id !== null && previous.userOpHash === null) {
      postToFrame({
        v: PROTOCOL_VERSION,
        type: 'cancel-request',
        id: previous.id,
      })
    }
    endRequest(
      previous,
      interruptedError(
        previous,
        new WdkWebError('rejected', 'replaced by a newer request')
      )
    )
  }

  function onDialogClose(): void {
    if (dialog.open || closedByClient) return
    // The user closed the dialog (Escape or a back gesture).
    const request = current
    current = null
    clearCloseTimer()
    wipeSigner()
    if (request) {
      endRequest(
        request,
        interruptedError(
          request,
          new WdkWebError('rejected', 'the signer dialog was closed')
        )
      )
    }
  }

  function handleFrameMessage(message: SignerToHost): void {
    if (message.type === 'ready') {
      ready.resolve({
        supported: message.supported,
        chainId: message.chainId,
        canExecute: message.canExecute,
        ...(message.reason === undefined ? {} : { reason: message.reason }),
      })
      return
    }
    const request = current
    if (!request || request.id === null) return
    if (!('id' in message) || message.id !== request.id) return
    switch (message.type) {
      case 'execute-sent':
        if (request.kind === 'execute') request.userOpHash = message.userOpHash
        return
      case 'execute-status':
        if (request.kind !== 'execute') return
        if (request.userOpHash === null) {
          failRequest(
            request,
            new WdkWebError('failed', 'status received before the send')
          )
          return
        }
        current = null
        hideDialog()
        request.settler.resolve({
          userOpHash: request.userOpHash,
          status: message.status,
          ...(message.txHash === undefined ? {} : { txHash: message.txHash }),
        })
        return
      case 'message-signed':
        if (request.kind !== 'sign') return
        current = null
        // Leaves the signer's "signed" screen up for a moment.
        hideDialogSoon()
        request.settler.resolve({
          signature: message.signature,
          ownerAddress: message.ownerAddress,
          safeAddress: message.safeAddress,
        })
        return
      case 'revealed':
        if (request.kind !== 'reveal') return
        current = null
        hideDialog()
        request.settler.resolve()
        return
      case 'rejected':
        if (request.kind === 'execute' && request.userOpHash !== null) {
          // The operation already left: keep its hash instead of an error.
          current = null
          hideDialog()
          endRequest(request, rejectionError(message))
          return
        }
        failRequest(request, rejectionError(message))
        return
    }
  }

  function finishCreate(
    pending: PendingCreate,
    outcome: { wallet: CreatedWallet } | { error: WdkWebError }
  ): void {
    if (pendingCreate === pending) pendingCreate = null
    clearInterval(pending.pollId)
    clearTimeout(pending.timeoutId)
    if ('wallet' in outcome) {
      pending.settler.resolve(outcome.wallet)
      return
    }
    pending.popup.close()
    pending.settler.reject(outcome.error)
  }

  async function sendCreateContext(pending: PendingCreate): Promise<void> {
    try {
      const challenge = await pending.getChallenge().catch(() => {
        throw new WdkWebError('failed', 'could not get the challenge')
      })
      if (pendingCreate !== pending) return
      let accessToken: unknown
      if (pending.getAccessToken) {
        try {
          accessToken = await pending.getAccessToken()
        } catch {
          throw new WdkWebError('failed', 'could not get the access token')
        }
        if (pendingCreate !== pending) return
        // The validator treats an absent token as fine: the getter must
        // really have produced one.
        if (typeof accessToken !== 'string') throw invalidRequest()
      }
      const message = parseHostToSigner({
        v: PROTOCOL_VERSION,
        type: 'create-context',
        label: pending.label,
        challenge,
        ...(accessToken === undefined ? {} : { accessToken }),
        ...(pending.locale === undefined ? {} : { locale: pending.locale }),
      })
      if (!message) throw invalidRequest()
      postToSigner(pending.popup, message)
    } catch (error) {
      finishCreate(pending, { error: toWdkWebError(error) })
    }
  }

  function handlePopupMessage(
    pending: PendingCreate,
    message: SignerToHost
  ): void {
    if (message.type === 'ready') {
      if (!message.supported) {
        finishCreate(pending, {
          error: new WdkWebError(
            'unsupported',
            message.reason ?? 'passkeys are not supported'
          ),
        })
        return
      }
      if (pending.contextSent) return
      pending.contextSent = true
      void sendCreateContext(pending)
      return
    }
    if (message.type === 'wallet-created') {
      finishCreate(pending, {
        wallet: {
          safeAddress: message.safeAddress,
          ownerAddress: message.ownerAddress,
          ownerSignature: message.ownerSignature,
          nonce: message.nonce,
          encryptedSeed: message.encryptedSeed,
        },
      })
      return
    }
    if (message.type === 'rejected') {
      finishCreate(pending, { error: rejectionError(message) })
    }
  }

  function onMessage(event: MessageEvent): void {
    if (!isFromOrigin(event, signerOrigin)) return
    const source = event.source
    if (source === null) return
    const message = parseSignerToHost(event.data)
    if (!message) return
    if (source === frame.contentWindow) {
      handleFrameMessage(message)
      return
    }
    if (pendingCreate && source === pendingCreate.popup) {
      handlePopupMessage(pendingCreate, message)
    }
  }

  async function runRequest(
    request: DialogRequest,
    message: HostToSigner,
    getAccessToken: (() => Promise<string>) | undefined
  ): Promise<void> {
    let readyTimer: ReturnType<typeof setTimeout> | undefined
    try {
      const timedOut = new Promise<never>((_, reject) => {
        readyTimer = setTimeout(() => {
          reject(new WdkWebError('timeout', 'the signer did not become ready'))
        }, READY_TIMEOUT_MS)
      })
      let info: ReadyInfo
      try {
        info = await Promise.race([ready.promise, timedOut])
      } finally {
        clearTimeout(readyTimer)
      }
      if (current !== request) return
      if (!info.supported) {
        throw new WdkWebError(
          'unsupported',
          info.reason ?? 'passkeys are not supported'
        )
      }
      if (request.kind === 'execute' && !info.canExecute) {
        throw new WdkWebError('unsupported', 'the signer cannot execute')
      }
      let outgoing: HostToSigner | null = message
      if (getAccessToken) {
        let accessToken: unknown
        try {
          accessToken = await getAccessToken()
        } catch {
          throw new WdkWebError('failed', 'could not get the access token')
        }
        if (current !== request) return
        // The validator treats an absent token as fine: the getter must
        // really have produced one.
        if (typeof accessToken !== 'string') throw invalidRequest()
        outgoing = parseHostToSigner({ ...message, accessToken })
        if (!outgoing) throw invalidRequest()
      }
      if (!('id' in outgoing) || outgoing.id === undefined) {
        throw invalidRequest()
      }
      request.id = outgoing.id
      showDialog()
      postToSigner(frame.contentWindow, outgoing)
    } catch (error) {
      failRequest(request, toWdkWebError(error))
    }
  }

  function startRequest<K extends DialogKind>(
    kind: K,
    input: unknown,
    fields: (record: UnknownRecord) => UnknownRecord
  ): Promise<DialogResults[K]> {
    if (destroyed) {
      return Promise.reject(new WdkWebError('closed', 'client destroyed'))
    }
    if (!isRecord(input)) return Promise.reject(invalidRequest())
    const { expectedAddress, encryptedSeed, getAccessToken, locale } = input
    if (getAccessToken !== undefined && typeof getAccessToken !== 'function') {
      return Promise.reject(invalidRequest())
    }
    const tag = matchLocale(locale)?.tag
    // Checked before anything else happens, so an invalid call neither
    // replaces the pending request nor asks for a token.
    const message = parseHostToSigner({
      v: PROTOCOL_VERSION,
      ...fields(input),
      id: newRequestId(),
      expectedAddress,
      ...(encryptedSeed === undefined ? {} : { encryptedSeed }),
      ...(tag === undefined ? {} : { locale: tag }),
    })
    if (!message) return Promise.reject(invalidRequest())
    const settler = createSettler<DialogResults[K]>()
    const request = {
      kind,
      settler,
      id: null,
      userOpHash: null,
    } as unknown as DialogRequest
    const previous = current
    current = request
    clearCloseTimer()
    if (previous) replaceRequest(previous)
    void runRequest(
      request,
      message,
      // A request that carries its encrypted seed needs no token.
      encryptedSeed === undefined
        ? (getAccessToken as (() => Promise<string>) | undefined)
        : undefined
    )
    return settler.promise
  }

  function execute(input: Parameters<WdkWeb['execute']>[0]) {
    return startRequest('execute', input, (record) => ({
      type: 'execute-request',
      calls: record.calls,
      ...(record.attestation === undefined
        ? {}
        : { attestation: record.attestation }),
    }))
  }

  function signMessage(input: Parameters<WdkWeb['signMessage']>[0]) {
    return startRequest('sign', input, (record) => ({
      type: 'sign-message-request',
      message: record.message,
    }))
  }

  function revealRecoveryPhrase(
    input: Parameters<WdkWeb['revealRecoveryPhrase']>[0]
  ) {
    return startRequest('reveal', input, () => ({ type: 'reveal-request' }))
  }

  function sendTransfer(input: Parameters<WdkWeb['sendTransfer']>[0]) {
    if (destroyed) {
      return Promise.reject(new WdkWebError('closed', 'client destroyed'))
    }
    if (!isRecord(input)) return Promise.reject(invalidRequest())
    const { token, to, amount, ...rest } = input
    const data = encodeTransfer(to, amount)
    if (data === null || typeof token !== 'string' || !ADDRESS.test(token)) {
      return Promise.reject(invalidRequest())
    }
    return execute({
      ...rest,
      calls: [{ to: token, value: '0', data }],
    } as Parameters<WdkWeb['execute']>[0])
  }

  function openSignerPopup(tag: string): Window | null {
    try {
      return window.open(
        `${signerOrigin}/?mode=create&lang=${tag}`,
        POPUP_NAME,
        POPUP_FEATURES
      )
    } catch {
      return null
    }
  }

  function createWallet(input: Parameters<WdkWeb['createWallet']>[0]) {
    if (destroyed) {
      return Promise.reject(new WdkWebError('closed', 'client destroyed'))
    }
    if (!isRecord(input) || typeof input.getChallenge !== 'function') {
      return Promise.reject(invalidRequest())
    }
    const { label, getChallenge, getAccessToken, locale } = input
    if (getAccessToken !== undefined && typeof getAccessToken !== 'function') {
      return Promise.reject(invalidRequest())
    }
    // Checked before the popup opens or the challenge is fetched: the same
    // rule the signer applies, with a placeholder challenge.
    if (
      !parseHostToSigner({
        v: PROTOCOL_VERSION,
        type: 'create-context',
        label,
        challenge: { message: 'x', nonce: 'x' },
      })
    ) {
      return Promise.reject(invalidRequest())
    }
    if (pendingCreate) {
      // A second window.open would navigate the popup during a passkey ceremony.
      try {
        pendingCreate.popup.focus()
      } catch {
        // Focus is best effort.
      }
      return Promise.reject(new WdkWebError('failed', 'busy'))
    }
    // Must run before any await so the browser treats it as a user gesture.
    const callTag = matchLocale(locale)?.tag
    const popup = openSignerPopup(callTag ?? defaultTag)
    if (!popup) {
      return Promise.reject(
        new WdkWebError('popup-blocked', 'the signer popup was blocked')
      )
    }
    const settler = createSettler<CreatedWallet>()
    const pending: PendingCreate = {
      settler,
      popup,
      label,
      locale: callTag,
      getChallenge,
      getAccessToken,
      contextSent: false,
      closedSeen: false,
      pollId: setInterval(() => {
        if (!popup.closed) return
        // A wallet-created sent just before the popup closed may still be queued.
        if (!pending.closedSeen) {
          pending.closedSeen = true
          return
        }
        finishCreate(pending, {
          error: new WdkWebError('closed', 'signer popup closed'),
        })
      }, POPUP_POLL_MS),
      timeoutId: setTimeout(() => {
        finishCreate(pending, {
          error: new WdkWebError('timeout', 'wallet creation timed out'),
        })
      }, createTimeoutMs),
    }
    pendingCreate = pending
    return settler.promise
  }

  function destroy(): void {
    if (destroyed) return
    destroyed = true
    window.removeEventListener('message', onMessage)
    dialog.removeEventListener('close', onDialogClose)
    clearCloseTimer()
    const closed = () => new WdkWebError('closed', 'client destroyed')
    const request = current
    current = null
    wipeSigner()
    request?.settler.reject(closed())
    ready.reject(closed())
    if (pendingCreate) finishCreate(pendingCreate, { error: closed() })
    dialog.remove()
  }

  window.addEventListener('message', onMessage)
  dialog.addEventListener('close', onDialogClose)

  return {
    ready: ready.promise,
    createWallet,
    execute,
    signMessage,
    revealRecoveryPhrase,
    sendTransfer,
    destroy,
  }
}
