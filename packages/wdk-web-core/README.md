# @space-uy/wdk-web-core

[![npm](https://img.shields.io/npm/v/@space-uy/wdk-web-core?color=14a373)](https://www.npmjs.com/package/@space-uy/wdk-web-core)
[![license](https://img.shields.io/badge/license-Apache--2.0-64748b)](https://github.com/SpaceUY/wdk-web/blob/main/packages/wdk-web-core/LICENSE)
[![part of wdk-web](https://img.shields.io/badge/part%20of-wdk--web-64748b)](https://github.com/SpaceUY/wdk-web)

**Self-custody wallets for websites, built on Tether's WDK.** This package is the host SDK your site imports, the host ↔ signer protocol, the signer runtime and the build helpers of [wdk-web](https://github.com/SpaceUY/wdk-web). The root README has the big picture: [architecture, seed format and security model](https://github.com/SpaceUY/wdk-web#readme).

## Install

Your site imports only the host SDK. The package still installs WDK as a dependency, for the signer entry; the host entry never imports it, so WDK does not reach your site's bundle.

```sh
pnpm add @space-uy/wdk-web-core
```

A signer page also installs the passkey package, an optional peer dependency (a site that only uses the host SDK does not need it):

```sh
pnpm add @space-uy/wdk-web-core @space-uy/wdk-web-passkey
```

Version 0.3.0. Inside this monorepo use `"@space-uy/wdk-web-core": "workspace:*"`; the tarballs attached to a GitHub release work too.

| Entry | For | Imports |
|---|---|---|
| `@space-uy/wdk-web-core` | Your site: `createWdkWeb`, `WdkWebError`, the protocol types and guards | Nothing outside its own `client/` and `protocol/` folders. No WDK. |
| `@space-uy/wdk-web-core/signer` | The signer page: `startSignerRuntime`, the wallet layer, decoders, the DOM screens | `@space-uy/wdk-web-passkey` and WDK |
| `@space-uy/wdk-web-core/build` | The signer's build (Node): security headers and the Vite plugin | `vite` (optional peer dependency) |

Workspace apps resolve these entries from `src/` through the `source` export condition (add `'source'` to Vite's `resolve.conditions`, as the example apps do). Outside the workspace, build the packages first (`pnpm --filter @space-uy/wdk-web-core build`).

## Host SDK

```ts
import { createWdkWeb, WdkWebError } from '@space-uy/wdk-web-core'

const wallet = createWdkWeb({ signerOrigin: 'https://signer.example.com', name: 'Acme' })

const info = await wallet.ready // { supported, reason?, chainId, canExecute }

// Call it straight from a click handler (popup blockers).
const created = await wallet.createWallet({
  label: user.email, // the passkey's name in the OS
  getChallenge: () => api.getWalletChallenge(), // { message, nonce } from your backend
})
// created: { safeAddress, ownerAddress, ownerSignature, nonce, encryptedSeed }
// Verify `ownerSignature` over the challenge on your backend, then store `encryptedSeed` with the user.

try {
  const signed = await wallet.signMessage({
    message: 'Hello',
    expectedAddress: created.safeAddress,
    encryptedSeed: created.encryptedSeed,
  })
  // signed: { signature, ownerAddress, safeAddress }

  const sent = await wallet.sendTransfer({
    token: '0x…', // the ERC-20 contract
    to: '0x…',
    amount: 1_500_000n, // in the token's smallest unit
    expectedAddress: created.safeAddress,
    encryptedSeed: created.encryptedSeed,
  })
  // sent: { userOpHash, status: 'confirmed' | 'failed' | 'timeout' | 'pending', txHash? }
} catch (error) {
  if (error instanceof WdkWebError) console.log(error.code)
}

// Face ID, then the 24 words on the signer's own screen. They never reach your page: this resolves
// with nothing once the user closes them.
await wallet.revealRecoveryPhrase({ expectedAddress: created.safeAddress, encryptedSeed: created.encryptedSeed })

wallet.destroy() // removes the dialog and the listener, rejects anything pending with `closed`
```

### `createWdkWeb(options)`

| Option | |
|---|---|
| `signerOrigin` | Required. The signer's origin; any URL is reduced to its origin. Throws `WdkWebError('failed')` when invalid. |
| `name` | Your app's name, for the dialog's label and the frame's title (`"Acme Signer"`). Up to 64 characters. |
| `createTimeoutMs` | How long `createWallet` waits for the popup (default 300000; values outside 1000-1800000 fall back to the default). |

It adds a `<dialog>` with the signer's iframe to `document.body`, so call it in the browser, after `body` exists. Create one client per page.

### Methods

| Method | Resolves with |
|---|---|
| `ready` | `ReadyInfo`: `supported`, `reason?`, `chainId`, `canExecute` (false in no-network mode). Rejects with `closed` after `destroy()`. |
| `createWallet({ label, getChallenge, getAccessToken?, locale? })` | `CreatedWallet`. Opens the signer as a popup: call it from a user gesture. `getAccessToken` is called once the popup is ready; the signer hands the token to the seed source's `save`, which a backup source sends to your backend. |
| `execute({ calls, expectedAddress, encryptedSeed?, getAccessToken?, attestation?, locale? })` | `ExecuteResult`. `calls` are `{ to, value, data }` with `value` a decimal string. `attestation` is an optional string (three base64url parts, at most 8192 characters) handed unverified to the confirmation view (`present`); a presenter that relies on it checks it. |
| `signMessage({ message, expectedAddress, encryptedSeed?, getAccessToken?, locale? })` | `SignedMessage` (`signature` is an EIP-191 signature by the owner key). |
| `revealRecoveryPhrase({ expectedAddress, encryptedSeed?, getAccessToken?, locale? })` | `void`. |
| `sendTransfer({ token, to, amount, expectedAddress, encryptedSeed?, getAccessToken?, locale? })` | `ExecuteResult`. Encodes one ERC-20 `transfer(to, amount)` call and calls `execute`. `amount` is a `bigint`. |
| `destroy()` | Nothing. |

`encryptedSeed` or `getAccessToken` says where the signer gets the seed: pass the encrypted seed, or a function returning an access token that a backup seed source (see [`@space-uy/wdk-backup-http`](https://github.com/SpaceUY/wdk-web/tree/main/packages/wdk-backup-http)) sends to your backend. The function is called only when the request is about to be posted. `locale` is `en`, `es` or `pt` (default `en`).

`expectedAddress` makes the signer refuse to act if the user picks another wallet's passkey.

One request at a time: a new request rejects the pending one with `rejected` without closing the dialog. When the user closes the dialog the pending request rejects with `rejected` and the signer wipes whatever it shows.

`execute` and `sendTransfer` resolve with `status: 'pending'` and the hash when the request ends (the dialog closes, a newer request replaces it, the signer rejects) after the operation was already sent.

### Errors

`WdkWebError` has a `code`:

| Code | Meaning |
|---|---|
| `unsupported` | No passkey PRF here, or the signer cannot execute (no network): send the user elsewhere. |
| `rejected` | The user cancelled, or the dialog closed or a newer request replaced this one before the request was posted (for `execute`) or at any point (for signing and reveal). |
| `denied` | The signer's rules refused the request. |
| `wrong-wallet` | The passkey or the encrypted seed belongs to another wallet than `expectedAddress`. |
| `seed-unavailable` | The request carried no encrypted seed and the signer's seed source needs one (`fromRequest()`). Errors from a backup seed source, a 404 included, arrive as `failed`. |
| `invalid-request` | The input is malformed, or the signer refused it. |
| `popup-blocked` | `createWallet` was not called from a user gesture. |
| `closed` | The popup closed, or the client was destroyed. |
| `timeout` | The signer did not become ready, or creation took too long. |
| `failed` | Anything else (the message never carries secrets). Also an `execute` whose dialog was closed or replaced after the request was posted but before the signer reported it sent: the message says the operation may have been sent, so check before retrying. |

### Protocol

Also exported: `PROTOCOL_VERSION`, the message types (`HostToSigner`, `SignerToHost`, `Call`, `RejectedCode`, `SeedSource`, `SeedRequest`), the parsers (`parseHostToSigner`, `parseHostToSignerWithId`, `parseSignerToHost`), `isFromOrigin(event, origin)` (exact origin check) and the locale helpers (`LOCALES`, `DEFAULT_LOCALE`, `matchLocale`, `parseLocale`). Every message is checked in both directions: origin first, then shape. Malformed, oversized or older-version messages are ignored or answered with `invalid-request`.

## Signer runtime

```ts
import {
  createDomSignerUi, fromRequest, generateMnemonic, predictSafeAddress, startSignerRuntime,
  waitForUserOperation, withOwner, withSafeAccount,
} from '@space-uy/wdk-web-core/signer'
import {
  createIndexedDbSeedStore, createPasskey, detectPasskeySupport, getPrfOutput, seedFormatFromNamespace,
} from '@space-uy/wdk-web-passkey'

startSignerRuntime({
  hostOrigin: 'https://app.example.com', // the one site allowed to talk to the signer
  rpId: window.location.hostname,
  rpName: 'Acme',
  seedFormat: seedFormatFromNamespace('acme-wdk'), // never change it
  network: null, // or a NetworkConfig; null = create and sign only
  chainId: 11155111, // required when network is null
  policies: { rules: [] }, // with no rules every write is refused
  asset: { address: '0x…', symbol: 'TOKEN', decimals: 6 },
  seedSource: fromRequest(),
  seedStore: createIndexedDbSeedStore(),
  ui: createDomSignerUi(document.getElementById('view')!, { appName: 'Acme' }),
  mode: window.opener ? 'create-popup' : 'iframe',
  target: window.opener ?? (window.parent !== window ? window.parent : null),
  passkey: { detect: detectPasskeySupport, create: createPasskey, getPrf: getPrfOutput },
  wallet: { generateMnemonic, withOwner, withSafeAccount, predictSafeAddress, waitForUserOperation },
})
```

`apps/signer-example` is the complete version, with settings, rules and the `Buffer` global WDK needs. A signer bundles WDK, so it needs the same Vite aliases as the example (`buffer`, `sodium-universal`).

`SignerRuntimeDeps` also takes `present` (your own confirmation view, default `createDefaultPresenter`), `closeWindow` and `revealTimeoutMs` (default 3 minutes).

| Export | What it does |
|---|---|
| `startSignerRuntime(deps)` | Listens for host messages (exact origin only) and runs create, execute, sign and reveal. Throws when `network` is `null` without a valid `chainId`, or when `chainId` differs from `network.chainId`. An invalid `hostOrigin` throws nothing: the signer then accepts and sends no message. |
| `SignerPolicies` | `{ rules, decoders? }`. `rules` are `@tetherto/wdk-policies` rules (type `WdkPolicy`). |
| `decodeCall`, `DEFAULT_DECODERS`, `erc20TransferDecoder`, `erc20ApproveDecoder`, `erc4626DepositDecoder`, `erc4626RedeemDecoder`, `erc7540RequestRedeemDecoder` | Decode calls so rules and the confirmation screen can read them. Undecodable calls are refused. |
| `checkCalls(calls, decoders)` | Decodes a batch; refuses it whole when one call cannot be decoded. |
| `fromRequest()`, `cached(source, store)`, `SeedUnavailableError` | Seed sources (a `SeedSource` has `load` and, optionally, `save`). `cached` reads the local store first and stores a seed only after it opened the expected wallet. |
| `createDomSignerUi(root, { appName? })`, `SignerUi` | The default screens, and the interface to replace them. |
| `createDefaultPresenter({ asset, chainName? })`, `presentMessage`, `Presenter` | Build the confirmation view from decoded calls. |
| `offlineNetwork(chainId)`, `NetworkConfig`, `GasConfig`, `toWdkConfig` | Network settings. `GasConfig` is `sponsored` or `token`. Only EntryPoint v0.7 is supported. |
| `generateMnemonic`, `withOwner`, `withSafeAccount`, `predictSafeAddress`, `waitForUserOperation`, `verifyPersonalMessage` | The wallet layer over WDK. |
| `toFailure`, `SignerFailure` | Map errors to the protocol's `rejected` codes. |

## Build: security headers and the Vite plugin

```ts
// vite.config.ts of the signer
import { wdkSignerSecurity } from '@space-uy/wdk-web-core/build'

export default {
  plugins: wdkSignerSecurity({
    hostOrigin: 'https://app.example.com',
    endpoints: ['https://rpc.example.com', 'https://bundler.example.com', 'https://paymaster.example.com'],
    appleAppIds: ['ABCDE12345.com.example.app'], // optional
  }),
}
```

| Export | |
|---|---|
| `wdkSignerSecurity({ hostOrigin, endpoints, appleAppIds? })` | Vite plugins. Build: injects the meta CSP and emits `_headers` (and `.well-known/apple-app-site-association` when `appleAppIds` is not empty). Dev server: serves the Apple file. Preview: sends the security headers. |
| `connectOrigins(endpoints)` | The sorted, de-duplicated origins of the endpoints. |
| `metaCsp({ endpoints })` | The policy for a `<meta>` tag (everything but `frame-ancestors`). |
| `headerCsp({ hostOrigin, endpoints })` | The full policy, with `frame-ancestors <hostOrigin>`. |
| `securityHeaders({ hostOrigin, endpoints })` | All headers as an object. |
| `headersFile({ hostOrigin, endpoints }, { appleAppSiteAssociation })` | The `_headers` file (Netlify / Cloudflare Pages). |

`endpoints` must list every URL the signer calls (RPC, bundler, paymaster, backup): the policy's `connect-src` allows nothing else besides the signer's own origin.
