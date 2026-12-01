// The SDK a site imports. It never loads WDK and never sees the seed: it embeds the signer (its own
// origin) in a modal <dialog> for confirmations, opens it as a popup for wallet creation (Safari
// can't create a passkey in a cross-origin iframe), and passes messages.
import { isFromOrigin, type AddressKind, type Challenge, type HostToSigner, type SendStatus, type SignerToHost } from './protocol.js'

export type WdkWebOptions = {
  /** Where the signer is served, e.g. https://signer.example.com (http://localhost:5174 in dev). */
  signerOrigin: string
  /** Your app's name, for the dialog's accessible label and error messages ("Acme" → "Acme Signer"). */
  name?: string
}

/** `encryptedSeed`: store it on the backend; pass it back for every signature. Only the passkey opens it. */
export type CreatedWallet = { address: string; addressKind: AddressKind; signature: string; nonce: string; encryptedSeed: string }
export type SignedMessage = { signature: string; valid: boolean; address: string }
export type SignerInfo = { supported: boolean; canSend: boolean; chainId: number }
/** `pending`: the user closed the signer before the transaction was mined. */
export type SentTransfer = { userOpHash: string; amount: string; fee: string; status: SendStatus | 'pending'; txHash?: string }

export type WdkWebErrorCode = 'unsupported' | 'rejected' | 'popup-blocked' | 'closed' | 'no-network-config'

export class WdkWebError extends Error {
  constructor(
    readonly code: WdkWebErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'WdkWebError'
  }
}

export type WdkWeb = {
  /** Resolves once the embedded signer has loaded; `supported: false` means send the user to the app. */
  ready: Promise<SignerInfo>
  /**
   * Creates the user's wallet in a signer popup and signs the backend's registration challenge with it.
   * Call it straight from a click handler (popup blockers); `getChallenge` runs while the popup loads.
   */
  createWallet(input: { label: string; getChallenge: () => Promise<Challenge> }): Promise<CreatedWallet>
  /** Shows the signer's own confirmation screen; the user approves with Face ID / Touch ID there. */
  signMessage(input: { message: string; expectedAddress: string; encryptedSeed: string }): Promise<SignedMessage>
  /**
   * Sends `amount` (decimal string) of the wallet's gas token to `to`. The signer shows the real
   * details and the balance; resolves once mined (or when the user closes the signer after sending).
   */
  sendTransfer(input: {
    to: string
    amount: string
    expectedAddress: string
    encryptedSeed: string
    onSent?: (s: SentTransfer) => void
  }): Promise<SentTransfer>
  /**
   * Shows the wallet's recovery phrase on the signer's own screen, after Face ID / Touch ID. The words
   * never reach your page: this resolves (with nothing) once the user closes it.
   */
  revealRecoveryPhrase(input: { expectedAddress: string; encryptedSeed: string }): Promise<void>
  destroy(): void
}

const STYLE_ID = 'wdk-web-style'
const STYLES = `
dialog.wdk-web { padding: 0; border: 0; border-radius: 20px; background: transparent; width: min(440px, calc(100vw - 32px)); }
dialog.wdk-web:modal { overscroll-behavior: contain; }
dialog.wdk-web::backdrop { background: rgb(0 0 0 / .6); backdrop-filter: blur(4px); overflow: hidden; overscroll-behavior: contain; }
dialog.wdk-web iframe { display: block; width: 100%; height: min(520px, calc(100svh - 48px)); border: 0; border-radius: 20px; }
`

export function createWdkWeb({ signerOrigin, name = 'Wallet' }: WdkWebOptions): WdkWeb {
  const origin = new URL(signerOrigin).origin
  const title = `${name} Signer`

  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = STYLES
    document.head.append(style)
  }

  // A closed modal dialog still loads its iframe, so the signer is warm before the first request.
  const dialog = document.createElement('dialog')
  dialog.className = 'wdk-web'
  dialog.setAttribute('aria-label', title)
  const iframe = document.createElement('iframe')
  iframe.title = title
  iframe.allow = `publickey-credentials-get ${origin}; publickey-credentials-create ${origin}`
  iframe.src = `${origin}/`
  dialog.append(iframe)
  document.body.append(dialog)

  let resolveReady!: (v: SignerInfo) => void
  const ready = new Promise<SignerInfo>((r) => (resolveReady = r))

  // One pending request per kind is enough for a site: a new one replaces the old.
  let pendingSign: { id: string; resolve: (v: SignedMessage) => void; reject: (e: WdkWebError) => void } | null = null
  let pendingCreate: {
    popup: Window
    challenge: Challenge | null
    popupReady: boolean
    label: string
    resolve: (v: CreatedWallet) => void
    reject: (e: WdkWebError) => void
    watch: number
  } | null = null

  let pendingReveal: { id: string; resolve: () => void; reject: (e: WdkWebError) => void } | null = null

  let pendingSend: {
    id: string
    sent: SentTransfer | null
    onSent?: (s: SentTransfer) => void
    resolve: (v: SentTransfer) => void
    reject: (e: WdkWebError) => void
  } | null = null

  const failSign = (error: WdkWebError) => {
    pendingSign?.reject(error)
    pendingSign = null
    if (dialog.open) dialog.close()
  }

  const failReveal = (error: WdkWebError) => {
    pendingReveal?.reject(error)
    pendingReveal = null
    if (dialog.open) dialog.close()
  }

  // Closing after the transfer was sent isn't a failure: it's on chain, just not mined yet.
  const endSend = (error: WdkWebError) => {
    const p = pendingSend
    if (!p) return
    pendingSend = null
    if (p.sent) p.resolve(p.sent)
    else p.reject(error)
    if (dialog.open) dialog.close()
  }

  const closeSoon = (ms: number) =>
    window.setTimeout(() => {
      if (dialog.open && !pendingSign && !pendingSend && !pendingReveal) dialog.close()
    }, ms)

  const failCreate = (error: WdkWebError) => {
    if (!pendingCreate) return
    window.clearInterval(pendingCreate.watch)
    pendingCreate.reject(error)
    pendingCreate = null
  }

  // One request at a time in the dialog: a new one cancels whatever was pending. It must NOT close
  // the dialog: the 'close' event fires later (a queued task) and would cancel the new request.
  const replaceAll = () => {
    const replaced = new WdkWebError('rejected', 'Replaced by a new request')
    pendingReveal?.reject(replaced)
    pendingReveal = null
    pendingSign?.reject(replaced)
    pendingSign = null
    const send = pendingSend
    pendingSend = null
    if (send?.sent) send.resolve(send.sent)
    else send?.reject(replaced)
  }

  const sendCreateContext = () => {
    const c = pendingCreate
    if (!c || !c.popupReady || !c.challenge) return
    const msg: HostToSigner = { type: 'create-context', label: c.label, challenge: c.challenge }
    c.popup.postMessage(msg, origin)
  }

  // Esc / back gesture on the dialog = the user backed out. The signer wipes its screen either way
  // (a revealed recovery phrase must not stay in a hidden iframe).
  dialog.addEventListener('close', () => {
    const hide: HostToSigner = { type: 'hide' }
    iframe.contentWindow?.postMessage(hide, origin)
    if (pendingSign) failSign(new WdkWebError('rejected', 'Closed by the user'))
    if (pendingSend) endSend(new WdkWebError('rejected', 'Closed by the user'))
    if (pendingReveal) failReveal(new WdkWebError('rejected', 'Closed by the user'))
  })

  const onMessage = (event: MessageEvent) => {
    if (!isFromOrigin(event, origin)) return
    const data = event.data as SignerToHost
    const fromPopup = pendingCreate !== null && event.source === pendingCreate.popup
    switch (data?.type) {
      case 'ready':
        if (fromPopup) {
          pendingCreate!.popupReady = true
          return sendCreateContext()
        }
        return resolveReady({ supported: data.supported, canSend: data.canSend, chainId: data.chainId })
      case 'unsupported':
        if (fromPopup) return failCreate(new WdkWebError('unsupported', data.reason))
        resolveReady({ supported: false, canSend: false, chainId: 0 })
        failReveal(new WdkWebError('unsupported', data.reason))
        endSend(new WdkWebError('unsupported', data.reason))
        return failSign(new WdkWebError('unsupported', data.reason))
      case 'wallet-created': {
        if (!pendingCreate) return
        const { resolve, reject } = pendingCreate
        window.clearInterval(pendingCreate.watch)
        pendingCreate = null
        if (data.addressKind !== 'safe') {
          return reject(new WdkWebError('no-network-config', 'The signer has no network config, so it only knows the owner key'))
        }
        return resolve({
          address: data.address,
          addressKind: data.addressKind,
          signature: data.signature,
          nonce: data.nonce,
          encryptedSeed: data.encryptedSeed,
        })
      }
      case 'signed':
        if (pendingSign?.id !== data.id) return
        pendingSign.resolve({ signature: data.signature, valid: data.valid, address: data.address })
        pendingSign = null
        // Leave the signer's "Signed" screen up for a moment so the user sees it worked.
        closeSoon(1500)
        return
      case 'sent':
        if (pendingSend?.id !== data.id) return
        pendingSend.sent = { userOpHash: data.userOpHash, amount: data.amount, fee: data.fee, status: 'pending' }
        pendingSend.onSent?.(pendingSend.sent)
        return
      case 'send-status': {
        if (pendingSend?.id !== data.id || !pendingSend.sent) return
        const done: SentTransfer = { ...pendingSend.sent, status: data.status, txHash: data.txHash }
        pendingSend.resolve(done)
        pendingSend = null
        closeSoon(2500)
        return
      }
      case 'revealed': {
        if (pendingReveal?.id !== data.id) return
        const { resolve } = pendingReveal
        pendingReveal = null
        resolve()
        if (dialog.open) dialog.close()
        return
      }
      case 'rejected':
        if (pendingReveal?.id === data.id) return failReveal(new WdkWebError('rejected', data.reason))
        if (pendingSend?.id === data.id) return endSend(new WdkWebError('rejected', data.reason))
        if (pendingSign?.id !== data.id) return
        return failSign(new WdkWebError('rejected', data.reason))
    }
  }
  window.addEventListener('message', onMessage)

  return {
    ready,

    createWallet({ label, getChallenge }) {
      failCreate(new WdkWebError('closed', 'Replaced by a new request'))
      const popup = window.open(`${origin}/?mode=create`, 'wdk-web-signer', 'popup,width=460,height=680')
      if (!popup) return Promise.reject(new WdkWebError('popup-blocked', `The browser blocked the ${title} window`))
      return new Promise<CreatedWallet>((resolve, reject) => {
        // The popup closes itself after success; closing it earlier means the user gave up.
        const watch = window.setInterval(() => {
          if (popup.closed) failCreate(new WdkWebError('closed', `The ${title} window was closed`))
        }, 500)
        pendingCreate = { popup, challenge: null, popupReady: false, label, resolve, reject, watch }
        getChallenge().then(
          (challenge) => {
            if (!pendingCreate || pendingCreate.popup !== popup) return
            pendingCreate.challenge = challenge
            sendCreateContext()
          },
          (error: unknown) => {
            popup.close()
            failCreate(new WdkWebError('rejected', error instanceof Error ? error.message : String(error)))
          }
        )
      })
    },

    signMessage({ message, expectedAddress, encryptedSeed }) {
      replaceAll()
      const id = crypto.randomUUID()
      return new Promise<SignedMessage>((resolve, reject) => {
        pendingSign = { id, resolve, reject }
        if (!dialog.open) dialog.showModal()
        const msg: HostToSigner = { type: 'sign-request', id, message, expectedAddress, encryptedSeed }
        iframe.contentWindow?.postMessage(msg, origin)
      })
    },

    sendTransfer({ to, amount, expectedAddress, encryptedSeed, onSent }) {
      replaceAll()
      const id = crypto.randomUUID()
      return new Promise<SentTransfer>((resolve, reject) => {
        pendingSend = { id, sent: null, onSent, resolve, reject }
        if (!dialog.open) dialog.showModal()
        const msg: HostToSigner = { type: 'send-request', id, to, amount, expectedAddress, encryptedSeed }
        iframe.contentWindow?.postMessage(msg, origin)
      })
    },

    revealRecoveryPhrase({ expectedAddress, encryptedSeed }) {
      replaceAll()
      const id = crypto.randomUUID()
      return new Promise<void>((resolve, reject) => {
        pendingReveal = { id, resolve, reject }
        if (!dialog.open) dialog.showModal()
        const msg: HostToSigner = { type: 'reveal-request', id, expectedAddress, encryptedSeed }
        iframe.contentWindow?.postMessage(msg, origin)
      })
    },

    destroy() {
      window.removeEventListener('message', onMessage)
      failReveal(new WdkWebError('closed', 'Destroyed'))
      endSend(new WdkWebError('closed', 'Destroyed'))
      failSign(new WdkWebError('closed', 'Destroyed'))
      failCreate(new WdkWebError('closed', 'Destroyed'))
      dialog.remove()
    },
  }
}
