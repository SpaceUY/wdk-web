// The postMessage protocol between a site (the SDK) and the signer. The seed never appears in plain
// text in any message: only its passkey-encrypted copy (stored by the host) passes through the
// host, and only the signer can open it, with the user's passkey.

type OriginLike = { isSameOrigin(other: OriginLike): boolean }
type OriginCtor = { from(input: unknown): OriginLike }

/**
 * Exact-origin check for postMessage, using the Origin API where the browser has it
 * (Chrome 145+, Safari 26.5+) and a parsed-URL comparison otherwise.
 */
export function isFromOrigin(event: MessageEvent, trusted: string): boolean {
  try {
    const OriginApi = (globalThis as unknown as { Origin?: OriginCtor }).Origin
    if (OriginApi) return OriginApi.from(event).isSameOrigin(OriginApi.from(trusted))
    const candidate = new URL(event.origin)
    return candidate.origin !== 'null' && candidate.origin === new URL(trusted).origin
  } catch {
    return false
  }
}

/** What the device calls its unlock, for button copy ("Confirm with Touch ID"). */
export function biometricName(): string {
  const ua = navigator.userAgent
  if (/iPhone|iPad/.test(ua)) return 'Face ID'
  if (/Macintosh/.test(ua)) return navigator.maxTouchPoints > 1 ? 'Face ID' : 'Touch ID'
  if (/Windows/.test(ua)) return 'Windows Hello'
  if (/Android/.test(ua)) return 'your fingerprint'
  return 'your passkey'
}

/** A backend challenge: the new wallet signs `message` to prove it controls the address. */
export type Challenge = { message: string; nonce: string }

export type HostToSigner =
  // To the creation popup: who the passkey is for and the challenge to sign once created.
  | { type: 'create-context'; label: string; challenge: Challenge }
  // To the iframe: `expectedAddress` makes the signer refuse if the user picked another passkey.
  // `encryptedSeed` is the backend's copy: only the user's passkey can open it, inside the signer.
  | { type: 'sign-request'; id: string; message: string; expectedAddress: string; encryptedSeed: string }
  // To the iframe: send `amount` (decimal, e.g. "1.5") of the gas token to `to`. The signer picks the
  // token and shows the real details itself; the host only proposes.
  | { type: 'send-request'; id: string; to: string; amount: string; expectedAddress: string; encryptedSeed: string }
  // To the iframe: show the recovery phrase on the signer's own screen. The words never leave the signer.
  | { type: 'reveal-request'; id: string; expectedAddress: string; encryptedSeed: string }
  // To the iframe: the host closed the dialog. The signer wipes whatever it was showing.
  | { type: 'hide' }

export type AddressKind = 'safe' | 'owner-key'

export type SendStatus = 'confirmed' | 'failed' | 'timeout'

export type SignerToHost =
  // `canSend` is false when the signer has no network config (it can still create and sign).
  | { type: 'ready'; supported: boolean; canSend: boolean; chainId: number }
  // The UserOperation reached the bundler. `fee` is formatted in the gas token, e.g. "0.42 USDT".
  | { type: 'sent'; id: string; userOpHash: string; fee: string; amount: string }
  | { type: 'send-status'; id: string; status: SendStatus; txHash?: string }
  // `encryptedSeed`: the new random seed, encrypted with the passkey. The host stores it on the backend.
  | { type: 'wallet-created'; address: string; addressKind: AddressKind; signature: string; nonce: string; encryptedSeed: string }
  | { type: 'signed'; id: string; signature: string; valid: boolean; address: string; addressKind: AddressKind }
  // The user saw the recovery phrase and closed it. Carries no words, on purpose.
  | { type: 'revealed'; id: string }
  | { type: 'rejected'; id: string; reason: string }
  | { type: 'unsupported'; reason: string }
