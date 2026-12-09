export const PROTOCOL_VERSION = 1

export type Call = { to: string; value: string; data: string }

export type HostToSigner =
  | {
      v: 1
      type: 'create-context'
      label: string
      challenge: { message: string; nonce: string }
      // Sent with the wallet's first backup upload.
      accessToken?: string
      locale?: string
    }
  | {
      v: 1
      type: 'execute-request'
      id: string
      calls: Call[]
      // Compact token the host's backend made for exactly these calls; only
      // the signer checks it.
      attestation?: string
      expectedAddress: string
      encryptedSeed?: string
      accessToken?: string
      locale?: string
    }
  | {
      v: 1
      type: 'sign-message-request'
      id: string
      message: string
      expectedAddress: string
      encryptedSeed?: string
      accessToken?: string
      locale?: string
    }
  | {
      v: 1
      type: 'reveal-request'
      id: string
      expectedAddress: string
      encryptedSeed?: string
      accessToken?: string
      locale?: string
    }
  // Without an id the host closed the dialog: the signer wipes everything.
  | { v: 1; type: 'cancel-request'; id?: string }

export type RejectedCode =
  | 'cancelled'
  | 'denied-by-policy'
  | 'wrong-wallet'
  | 'invalid-request'
  | 'unsupported'
  | 'seed-unavailable'
  | 'failed'

export type SignerToHost =
  | {
      v: 1
      type: 'ready'
      supported: boolean
      reason?: string
      chainId: number
      // false in no-network mode
      canExecute: boolean
    }
  | {
      v: 1
      type: 'wallet-created'
      safeAddress: string
      ownerAddress: string
      ownerSignature: string
      nonce: string
      encryptedSeed: string
    }
  | { v: 1; type: 'execute-sent'; id: string; userOpHash: string }
  | {
      v: 1
      type: 'execute-status'
      id: string
      status: 'confirmed' | 'failed' | 'timeout'
      txHash?: string
    }
  | {
      v: 1
      type: 'message-signed'
      id: string
      // EIP-191 signature by the owner key
      signature: string
      ownerAddress: string
      safeAddress: string
    }
  // Never carries the recovery phrase.
  | { v: 1; type: 'revealed'; id: string }
  | { v: 1; type: 'rejected'; id?: string; code: RejectedCode; reason: string }

export type SeedRequest = { encryptedSeed?: string; accessToken?: string }

export type SeedSource = {
  load(input: { safeAddress: string; request: SeedRequest }): Promise<string>
  save?(input: {
    safeAddress: string
    encryptedSeed: string
    request: SeedRequest
  }): Promise<void>
}
