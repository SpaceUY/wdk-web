// Passkey + PRF. The PRF output is never stored: seed.ts turns it into the key that encrypts and
// decrypts the WDK seed.
// The passkey's rp id is this page's hostname. For a native app to use the same passkey, that domain
// must list the app in /.well-known/apple-app-site-association (iOS) or assetlinks.json (Android).

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))

type PrfResults = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } }

export type CreatedPasskey = {
  prfEnabled: boolean | undefined
  // Safari returns the PRF output at creation; Chrome only on a later get().
  prfOutputAtCreate: ArrayBuffer | undefined
}

/** `salt`: the PRF input (SeedCrypto.prfSalt). `rpName`: the app name the OS shows next to the passkey. */
export async function createPasskey(label: string, salt: BufferSource, rpName: string): Promise<CreatedPasskey> {
  const credential = (await navigator.credentials.create({
    publicKey: {
      rp: { name: rpName, id: location.hostname },
      user: { id: random(16), name: label, displayName: label },
      challenge: random(32),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null
  if (!credential) throw new Error('Passkey creation returned nothing')
  const prf = (credential.getClientExtensionResults() as PrfResults).prf
  return { prfEnabled: prf?.enabled, prfOutputAtCreate: prf?.results?.first }
}

/** Discoverable unlock: the user picks their passkey; nothing about it is stored here. */
export async function getPrfOutput(salt: BufferSource): Promise<ArrayBuffer> {
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      rpId: location.hostname,
      userVerification: 'required',
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null
  if (!assertion) throw new Error('Passkey unlock returned nothing')
  const first = (assertion.getClientExtensionResults() as PrfResults).prf?.results?.first
  if (!first) throw new Error('This passkey did not return a PRF output (PRF not supported here)')
  return first
}

export async function describeSupport(): Promise<string> {
  const lines: string[] = []
  lines.push(`secure context: ${window.isSecureContext}`)
  lines.push(`rp id: ${location.hostname}`)
  lines.push(`PublicKeyCredential: ${typeof window.PublicKeyCredential !== 'undefined'}`)
  try {
    const uvpa = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
    lines.push(`platform authenticator (Face ID / Touch ID / Hello): ${uvpa}`)
  } catch (e) {
    lines.push(`platform authenticator check failed: ${String(e)}`)
  }
  const getCaps = (PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> })
    .getClientCapabilities
  if (getCaps) {
    try {
      const caps = await getCaps.call(PublicKeyCredential)
      lines.push(`client capabilities: prf extension = ${caps['extension:prf'] ?? 'not reported'}`)
    } catch (e) {
      lines.push(`getClientCapabilities failed: ${String(e)}`)
    }
  } else {
    lines.push('getClientCapabilities: not available in this browser')
  }
  lines.push(`in iframe: ${window.top !== window.self}`)
  return lines.join('\n')
}
