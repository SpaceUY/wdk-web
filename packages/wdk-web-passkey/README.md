# @space-uy/wdk-web-passkey

[![npm](https://img.shields.io/npm/v/@space-uy/wdk-web-passkey?color=0d8f63)](https://www.npmjs.com/package/@space-uy/wdk-web-passkey)
[![license](https://img.shields.io/badge/license-Apache--2.0-64748b)](https://github.com/SpaceUY/wdk-web/blob/main/packages/wdk-web-passkey/LICENSE)
[![runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-0d8f63)](https://www.npmjs.com/package/@space-uy/wdk-web-passkey?activeTab=dependencies)
[![part of wdk-web](https://img.shields.io/badge/part%20of-wdk--web-64748b)](https://github.com/SpaceUY/wdk-web)

**The passkey half of [wdk-web](https://github.com/SpaceUY/wdk-web).** Passkey + PRF, the AES-256-GCM encrypted seed format and a local store for the encrypted seed, on Web Crypto, WebAuthn and IndexedDB only. It runs in the signer page; your site never imports it. The root README explains [how the seed is kept](https://github.com/SpaceUY/wdk-web#how-the-seed-is-kept) and has the [known-answer test vector](https://github.com/SpaceUY/wdk-web#encrypted-seed-format).

## Install

```sh
npm install @space-uy/wdk-web-passkey
```

Version 0.3.0. Inside this monorepo use `"@space-uy/wdk-web-passkey": "workspace:*"`; the tarballs attached to a GitHub release work too.

## Seed format

```ts
import { decryptSeed, encryptSeed, prfSalt, seedFormatFromNamespace } from '@space-uy/wdk-web-passkey'

const format = seedFormatFromNamespace('acme-wdk') // never change it once users have wallets
// { prfLabel: 'acme-wdk-seed-v1', hkdfSalt: 'acme-wdk', hkdfInfo: 'acme-wdk-seed-wrap-v1' }

const salt = await prfSalt(format) // the PRF input: sha256(prfLabel)
const encrypted = await encryptSeed(phrase, prfOutput, format) // "v1.<iv>.<ciphertext+tag>"
const phraseAgain = await decryptSeed(encrypted, prfOutput, format)
```

`prfOutput` is the passkey's 32 PRF bytes (`ArrayBuffer` or `Uint8Array`). `encryptSeed` takes an optional fourth argument, the IV, for known-answer tests only. `decryptSeed` throws `WrongPasskeyError` for another passkey or format and `InvalidSeedFormatError` for a malformed value.

## Passkeys

| Function | |
|---|---|
| `detectPasskeySupport()` | `{ supported: true }` or `{ supported: false, reason }` with `reason` one of `no-webauthn`, `insecure-context`, `no-platform-authenticator`, `no-prf`. |
| `createPasskey({ rpId, rpName, label, salt })` | Creates a discoverable passkey; returns `{ credentialId, prfOutputAtCreate? }` (Safari returns the PRF output at creation, Chrome does not). |
| `getPrfOutput({ rpId, salt, credentialId? })` | One passkey prompt; returns the 32 PRF bytes. With `credentialId`, only that passkey is offered. |
| `discardPasskey({ rpId, credentialId })` | Best effort, never throws: asks the provider to remove a passkey this app just made and cannot use (WebAuthn Signal API; browsers without it do nothing). `createPasskey` and `createMnemonic` call it themselves when no wallet comes out of the attempt. |

Errors are `PasskeyError` with a `code`: `cancelled`, `not-allowed`, `already-exists`, `no-prf`, `unsupported`, `unknown`. The PRF output is never stored, and the browser's copy is zeroed after it is read.

## Seed lifecycle

```ts
import {
  createIndexedDbSeedStore, createMnemonic, deleteMnemonic, readMnemonic, seedFormatFromNamespace,
} from '@space-uy/wdk-web-passkey'
import { generateMnemonic } from '@space-uy/wdk-web-core/signer' // any function that returns a phrase works

const format = seedFormatFromNamespace('acme-wdk')
const store = createIndexedDbSeedStore() // database "wdk-web-passkey"; { dbName } to change it

// Creates the passkey, then generates the phrase and encrypts it. `generate` runs only after the passkey exists.
const { mnemonic, encryptedSeed } = await createMnemonic({
  format, rpId: location.hostname, rpName: 'Acme', label: 'ana@example.com', generate: () => generateMnemonic(),
})
await store.put(safeAddress, encryptedSeed)

// One passkey prompt; the phrase lives only in the returned string.
const phrase = await readMnemonic({ format, rpId: location.hostname, encryptedSeed: (await store.get(safeAddress))! })

await deleteMnemonic({ store, safeAddress }) // drops the local copy; the passkey stays in the OS
```

`EncryptedSeedStore` is `{ get, put, delete }`, keyed by the Safe address (lowercased). `put` accepts only a well-formed encrypted seed. Implement the type to keep seeds somewhere else.

The wipe of the PRF bytes happens on every exit. The mnemonic is never logged, stored or put in an error here.
