<p align="center">
  <img
    src="docs/assets/wdk-web-hero.svg"
    alt="WDK WEB: self-custody wallets for websites, built by SpaceDev"
    width="900"
  />
</p>

<p align="center">
  <strong>A self-custodial wallet on any website. Unlocked with Face ID. No seed phrase to write down.</strong>
</p>

<p align="center">
  <code>WDK IN THE BROWSER</code>
  &nbsp;·&nbsp;
  <code>PASSKEY + PRF</code>
  &nbsp;·&nbsp;
  <code>ERC-4337 SAFE</code>
  &nbsp;·&nbsp;
  <code>NO KEY SERVICE</code>
  &nbsp;·&nbsp;
  <code>ISOLATED SIGNER</code>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@space-uy/wdk-web-core"><img alt="npm @space-uy/wdk-web-core" src="https://img.shields.io/npm/v/@space-uy/wdk-web-core?label=wdk-web-core&color=0d8f63"></a>
  <a href="https://www.npmjs.com/package/@space-uy/wdk-web-passkey"><img alt="npm @space-uy/wdk-web-passkey" src="https://img.shields.io/npm/v/@space-uy/wdk-web-passkey?label=wdk-web-passkey&color=0d8f63"></a>
  <a href="https://www.npmjs.com/package/@space-uy/wdk-backup-http"><img alt="npm @space-uy/wdk-backup-http" src="https://img.shields.io/npm/v/@space-uy/wdk-backup-http?label=wdk-backup-http&color=0d8f63"></a>
  <a href="LICENSE"><img alt="License Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-64748b"></a>
</p>

<p align="center">
  <sub>@tetherto/wdk · WebAuthn PRF · HKDF-SHA256 · AES-256-GCM · Safe (ERC-4337) · Vite</sub>
</p>

## What this is

wdk-web gives a website self-custodial wallets built on [Tether's WDK](https://github.com/tetherto). The user unlocks with Face ID, Touch ID or Windows Hello, and there is no seed phrase to write down.

It is split into a **signer**, a page you host on its own origin, and an **SDK** your site imports. The signer runs WDK, owns the passkey and draws its own confirmation screens. The SDK embeds the signer in a modal `<dialog>` (an iframe) and opens it as a popup to create the wallet, because Safari won't create a passkey inside a cross-origin iframe. The SDK never loads WDK and never sees the seed.

**Built with:** `@tetherto/wdk` · `@tetherto/wdk-wallet-evm-erc-4337` · `@tetherto/wdk-policies` · WebAuthn PRF · Web Crypto · Vite

> **Status: proof of concept, not audited.** In manual testing on Sepolia with an ERC-4337 Safe it creates a wallet, signs a message, sends a token and reveals the recovery phrase; the e2e suite runs the same flows against a mocked network. See [Before production](#before-production).

## The problem

<p align="center">
  <img src="docs/assets/problem.svg" alt="Why self-custody on the web is hard: no browser WDK, app-only approval, a seed in a page, hosted keys" width="900" />
</p>

A company that wants its users to own their funds has no standard way to give them a wallet on the web. WDK runs in Node and React Native, so a web app has no supported path. Asking web users to install the app to approve each action loses most of them. A seed phrase sitting in a web page is unsafe, and a key service from another provider puts that provider back between the user and their funds.

> A good answer lets a web user get a wallet without the app, makes sure only that user can ever move the funds, and does not lose the wallet when the user loses a phone.

## Design decisions

<p align="center">
  <img src="docs/assets/options.svg" alt="Five designs compared: only WDK on the web with a passkey-unlocked seed keeps one model for web and app" width="900" />
</p>

We compared five designs and picked the only one that keeps WDK on web and mobile without a readable seed in the page.

| Option | Why not, or why |
|---|---|
| 1. Keep another wallet provider on the web | Two wallet stacks, and the provider stays in the loop. |
| 2. Web asks the phone app to approve | No seed on the web, but most web users have no app and every action waits for the phone. Kept as a fallback for browsers that cannot sign; the integrator builds it, this repository does not implement it. |
| 3. Backend signs through an EIP-7702 delegation | One executor key that can move everyone's funds, a custom delegation contract to audit, a KMS or HSM, and rotating the key needs every user's signature. |
| 4. The passkey owns the Safe directly | The safest on the web, but the web would not run WDK, gas is higher without a passkey precompile, and the user has no seed to take elsewhere. |
| **5. WDK on the web, seed unlocked by a passkey** | **One model for web and app, no backend key that moves funds, standard WDK modules and no contract of our own, and the user can export the seed and leave.** |

**ERC-4337 signed on the device, not EIP-7702 signed by a backend.** 4337 uses standard WDK modules and no contract of our own, so nothing new needs an audit, and the backend never holds power over user funds. The passkey does not decide between the two: it signs nothing itself. Its PRF output is the key that decrypts the stored seed, and the seed gives an ordinary Ethereum key.

What option 5 costs is written down in [The seed in memory](#the-seed-in-memory), [The signer's domain is permanent](#the-signers-domain-is-permanent) and [Before production](#before-production).

## What we built

<table>
  <tr>
    <td width="25%" valign="top">
      <strong>Host SDK</strong><br><br>
      <a href="packages/wdk-web-core"><code>@space-uy/wdk-web-core</code></a><br><br>
      <code>createWdkWeb()</code> for your site: create, sign, send, reveal. No WDK, no seed.
    </td>
    <td width="25%" valign="top">
      <strong>Signer runtime</strong><br><br>
      <a href="packages/wdk-web-core"><code>wdk-web-core/signer</code></a><br><br>
      WDK, call decoders, rules and confirmation screens. Security headers and the Vite plugin come from <code>wdk-web-core/build</code>.
    </td>
    <td width="25%" valign="top">
      <strong>Passkey + seed</strong><br><br>
      <a href="packages/wdk-web-passkey"><code>@space-uy/wdk-web-passkey</code></a><br><br>
      Passkey PRF, the encrypted seed format and a local store. No runtime dependencies.
    </td>
    <td width="25%" valign="top">
      <strong>Backup</strong><br><br>
      <a href="packages/wdk-backup-http"><code>@space-uy/wdk-backup-http</code></a><br><br>
      Keeps the encrypted seed on your backend over HTTP. Core types only.
    </td>
  </tr>
</table>

| Package | npm | What it is |
|---|---|---|
| [`@space-uy/wdk-web-core`](packages/wdk-web-core) | [0.3.0](https://www.npmjs.com/package/@space-uy/wdk-web-core) | The host SDK (`createWdkWeb`), the host ↔ signer message protocol, the signer runtime (`@space-uy/wdk-web-core/signer`) and the security headers and Vite plugin (`@space-uy/wdk-web-core/build`). |
| [`@space-uy/wdk-web-passkey`](packages/wdk-web-passkey) | [0.3.0](https://www.npmjs.com/package/@space-uy/wdk-web-passkey) | Passkey + PRF, the encrypted seed format and a local IndexedDB store. No runtime dependencies. |
| [`@space-uy/wdk-backup-http`](packages/wdk-backup-http) | [0.3.0](https://www.npmjs.com/package/@space-uy/wdk-backup-http) | A seed source that keeps encrypted seeds on your backend over HTTP. Depends on core for types only. |

All three are published to npm under the `@space-uy` scope, Apache-2.0 like WDK; the tarballs attached to a GitHub release and this workspace work too. Two example apps show how they fit together:

- [`apps/signer-example`](apps/signer-example): a signer page, configured with `VITE_*` variables. Its rules (which transactions it may send) are in one file, `src/policy.ts`.
- [`apps/host-example`](apps/host-example): a site that creates a wallet, signs a message, sends an asset and shows the recovery phrase.

## What this adds to WDK

WDK has no browser support today. These packages are the missing piece for any team that builds on WDK and has users on the web, not only for the project that started them:

- **A browser path for WDK** that keeps the seed out of the host page: WDK runs in an isolated signer, and the host only ever holds an encrypted copy.
- **One wallet on web and mobile.** The encrypted seed format is fixed and published with a known-answer test vector, so a React Native app that uses the same format and the same passkey opens the same wallet.
- **WDK's own building blocks, nothing custom on-chain.** A Safe account through `@tetherto/wdk-wallet-evm-erc-4337`, and rules in the format of `@tetherto/wdk-policies`. No contract of our own to audit.
- **Client-agnostic.** No client names, keys or endpoints are baked in; the rules and settings live in the signer page you host. `pnpm check:agnostic` fails if the name of the product that started this work slips into a tracked file.

## Architecture

<p align="center">
  <img src="docs/assets/architecture.svg" alt="wdk-web architecture: your site with the host SDK, the isolated signer page with WDK and the passkey, the bundler, the Safe account and your backend holding only the encrypted seed" width="900" />
</p>

<table>
  <tr>
    <td><strong>Your site</strong></td>
    <td>Imports <code>createWdkWeb</code>. Sends requests to the signer and stores the encrypted seed. Never loads WDK.</td>
  </tr>
  <tr>
    <td><strong>Host ↔ signer protocol</strong></td>
    <td><code>postMessage</code>, checked in both directions: exact origin first, then shape. Malformed, oversized or older-version messages are ignored or refused.</td>
  </tr>
  <tr>
    <td><strong>Signer page</strong></td>
    <td>A static page on its own origin. Runs WDK, owns the passkey, decodes every call, applies your rules and draws its own confirmation screens.</td>
  </tr>
  <tr>
    <td><strong>Passkey</strong></td>
    <td>The OS authenticator. Its PRF extension returns 32 secret bytes that become the key encrypting the seed.</td>
  </tr>
  <tr>
    <td><strong>Bundler + paymaster</strong></td>
    <td>Take the signed ERC-4337 UserOperation. Gas is sponsored or paid in a token.</td>
  </tr>
  <tr>
    <td><strong>Your backend</strong></td>
    <td>Optional. Keeps the encrypted seed next to the account through <code>@space-uy/wdk-backup-http</code>. Cannot open it.</td>
  </tr>
</table>

## How a request flows

<p align="center">
  <img src="docs/assets/request-flow.svg" alt="Request flow for sending an asset: the signer decodes the calls, shows its own confirmation, unlocks the seed with the passkey, applies your rules, signs and sends the UserOperation" width="900" />
</p>

The site only passes the request along. Before anything is shown, the signer decodes every call: one call it cannot read refuses the whole batch, and with no rules configured every write is refused. The user approves on the signer's own screen, which the site cannot change, and only then does the passkey release the secret that decrypts the seed. WDK checks the calls against your rules, signs and sends the operation to the bundler, and the signer disposes of WDK right after. A call your rules refuse ends as `denied` at that step, after the user approved, so the confirmation screen can show a transfer the rules will still refuse. The first transaction also deploys the Safe.

## How the seed is kept

<p align="center">
  <img src="docs/assets/seed-flow.svg" alt="How the seed is kept: the passkey PRF output becomes an AES-256-GCM key through HKDF, and only the encrypted seed leaves the signer" width="900" />
</p>

1. WDK generates a random 24-word seed inside the signer.
2. The passkey's [PRF extension](https://w3c.github.io/webauthn/#prf-extension) returns 32 secret bytes. HKDF-SHA256 turns them into an AES-256-GCM key, which encrypts the seed.
3. Only the encrypted copy leaves the signer. Your site stores it, for example on your backend, and passes it back with every request. Without the passkey it's useless, so storing it doesn't make you custodial.
4. Any device where the passkey syncs (iCloud Keychain, Google Password Manager) can open it. A native app can open it too, if the signer's domain lists the app.

The wallet is a Safe smart account (ERC-4337), so gas can be paid by a sponsor or in a token through a paymaster.

### Encrypted seed format

`v1.<iv>.<ciphertext+tag>`, base64url, AES-256-GCM. Every label comes from your **seed namespace** (2-63 lowercase letters, digits, `.`, `_` or `-`, starting with a letter or digit):

| | Value |
|---|---|
| PRF input | `sha256("<namespace>-seed-v1")` |
| HKDF-SHA256 salt / info | `"<namespace>"` / `"<namespace>-seed-wrap-v1"` |
| AES-GCM additional data | `"<namespace>-seed-v1"` |

`packages/wdk-web-passkey/tests/seed-format.test.ts` has a known-answer vector for the namespace `example-wdk`, so other implementations (e.g. a React Native app) can check they produce exactly the same bytes. With the PRF output `0x00 01 02 … 1f` (32 bytes, each byte equal to its index) and the IV `01 02 … 0c`:

| | Value |
|---|---|
| Phrase | `chase drill window assault bread travel lizard kidney gadget mass ecology rural prevent salt cinnamon autumn across afraid alone rifle hub enhance mom welcome` |
| PRF input (base64url) | `NH-7yCapCSjhKXTM-hJKGcPgv_ep7nL8XC_8P0cXbMQ` |
| Encrypted seed | `v1.AQIDBAUGBwgJCgsM.oL15csndP3Hihh6G4Atbd22FPpA7hl_MtTWsAVMtNLMVqOtI02p42El7fZolbqj--jpjLvkAN8l7dd444fCJ35VgcB4Vd9bAD1IXTGZdHFw82VyD2zan1YsQks8HNcNZ2jrDxpUPXXJDEoE2FvCvbulQCayEx-dwzPFTV7ScNOofy7J8cQnYNXIEUjGv6hmMa7YqcVyH89BzpZxonl4aEcbU6Vsquaw5X-cGvTer` |

The format never changes: a change would stop every existing seed from opening.

> **Pick a namespace once and never change it.** A different namespace derives different keys: existing users could no longer open their seeds.

## Security

<p align="center">
  <img src="docs/assets/security-boundary.svg" alt="Security boundary: the seed, PRF bytes and keys never leave the signer; the site and backend only see the encrypted seed, addresses, signatures and hashes" width="900" />
</p>

Anything that lets a page other than the configured host talk to the signer, that makes the signer sign or send without the user's confirmation or outside the configured rules, or that lets a seed or recovery phrase leave the signer is a vulnerability. See [SECURITY.md](SECURITY.md) to report one.

### Rules: with none, every write is refused

The signer decodes every call it is asked to execute (ERC-20 transfer and approve, ERC-4626 deposit and redeem, ERC-7540 request-redeem by default) and checks the batch against the rules you pass as `policies.rules`, in the format of `@tetherto/wdk-policies`. A batch with one call it cannot decode is refused as a whole. Unknown calls are refused. An empty `rules` list refuses every write. Nothing the host sends can add a rule.

### Security headers

The build adds a strict Content-Security-Policy to the page (`default-src 'none'`, only the signer's own scripts, `connect-src` limited to the signer's own origin and the RPC, bundler, paymaster and backup URL you configured) and writes `dist/_headers` (Netlify / Cloudflare Pages format) with the full set:

- `Content-Security-Policy` including `frame-ancestors <VITE_HOST_ORIGIN>`: only your site can embed the signer. This part only works as an HTTP header, so **your host must send it**. On another host (nginx, S3 + CloudFront, …), copy the headers from `_headers`.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, a restrictive `Permissions-Policy`.
- No `Cross-Origin-Opener-Policy`: the creation popup needs `window.opener` to answer your site.

The Vite plugin `wdkSignerSecurity` from `@space-uy/wdk-web-core/build` does this; see [its README](packages/wdk-web-core/README.md#build-security-headers-and-the-vite-plugin).

### The seed in memory

Signing with an Ethereum key (secp256k1) needs the key in JavaScript memory while it signs; no browser API can sign with it otherwise. The signer keeps that window as short as it can:

- It decrypts the seed only after the user confirms with their passkey, for that one action.
- WDK is disposed right after (it wipes its key bytes). The plain seed is never stored, logged or sent to the host.
- A revealed recovery phrase is wiped from the screen when the user is done, after 3 minutes (`revealTimeoutMs`), when the page is hidden, or when the host closes the dialog.
- If the host closes the dialog (`cancel-request`) while a passkey prompt is open, nothing is shown, signed, sent or revealed when the prompt resolves.
- JavaScript strings can't be zeroed. Dropping every reference is the most a page can do.

That's why the security headers matter: the real defense is that no script but the signer's own can ever run in it.

## Project numbers

<p align="center">
  <img src="docs/assets/metrics.svg" alt="Project numbers: 1,206 unit tests, 21 e2e tests, 6.7 kB host bundle, 0 runtime dependencies in wdk-web-passkey, 0 known vulnerabilities in the workspace" width="900" />
</p>

| | How to reproduce |
|---|---|
| **1,206 unit tests** (core 1,000 · passkey 123 · backup-http 54 · signer example 29) | `pnpm test` |
| **21 end-to-end tests** in Chromium with a virtual passkey, against the built signer with its production headers: create, sign, execute, reveal, cancel and the CSP | `pnpm e2e` |
| **6.7 kB** gzip for the whole host example's JavaScript, SDK included, because the host entry never imports WDK (`packages/wdk-web-core/tests/client/no-imports.test.ts` enforces it). The signer bundles WDK and ethers: 303 kB gzip. | `pnpm build`, then `gzip -9c` on `apps/*/dist/assets/*.js` |
| **0 known vulnerabilities** in this workspace. The overrides do not travel with the packages: an app that installs `@space-uy/wdk-web-core` still gets `ws` 8.21.0 through ethers, which its own audit flags (GHSA-37g9-w4hg-h9qr). It is Node-only and never reaches the signer's browser bundle; the app can add the same override. | `pnpm audit` |

## Quick start

You need Node 24 and pnpm 11.

```sh
pnpm install
pnpm dev:signer    # http://localhost:5174, in one terminal
pnpm dev:host      # http://localhost:5173, in another
```

Open <http://localhost:5173>. Without any network settings the signer runs in no-network mode: it can create a wallet and sign messages, but "Send asset" is refused. To send, give the signer an ERC-4337 network and the one token its example rules allow, for example:

```sh
VITE_WDK_RPC_URL=https://… VITE_WDK_BUNDLER_URL=https://… VITE_WDK_PAYMASTER_URL=https://… \
VITE_WDK_ENTRY_POINT_ADDRESS=0x0000000071727De22E5E9d8BAf0edAc6f37da032 \
VITE_WDK_ASSET_ADDRESS=0x… VITE_WDK_ASSET_SYMBOL=USDT VITE_WDK_ASSET_DECIMALS=6 \
  pnpm dev:signer
```

The dev servers use the ports in `SIGNER_PORT` (default 5174) and `HOST_PORT` (default 5173). If you change one, tell the other app: `VITE_HOST_ORIGIN` for the signer, `VITE_SIGNER_ORIGIN` for the host.

## Local verification

From a fresh clone:

1. `pnpm install`
2. `pnpm typecheck`
3. `pnpm lint`
4. `pnpm test`
5. `pnpm build`
6. `pnpm check:agnostic`
7. `pnpm e2e` (needs Playwright's Chromium: `pnpm --filter e2e exec playwright install chromium`)
8. `pnpm audit`

Every step passes. Stop the Quick start dev servers first: the e2e suite starts its own on the same ports, unless you set `SIGNER_PORT` and `HOST_PORT`. On a machine without Chromium's system libraries, install it with `playwright install --with-deps chromium`. The e2e suite builds the signer with the production headers and mocks the RPC, bundler and paymaster inside the browser, so it needs no network or funds.

## The SDK, in short

```ts
import { createWdkWeb, WdkWebError } from '@space-uy/wdk-web-core'

const wallet = createWdkWeb({ signerOrigin: 'https://signer.example.com', name: 'Acme' })
const info = await wallet.ready // { supported, chainId, canExecute, reason? }

// Call it straight from a click handler (popup blockers).
const created = await wallet.createWallet({
  label: user.email, // the passkey's name in the OS
  getChallenge: () => api.getWalletChallenge(), // { message, nonce } from your backend
})
// Verify `ownerSignature` over the challenge on your backend, then store `encryptedSeed` with the user.

await wallet.signMessage({ message: 'Hello', expectedAddress: created.safeAddress, encryptedSeed: created.encryptedSeed })
```

The full API, with every method and error code, is in [`packages/wdk-web-core`](packages/wdk-web-core/README.md).

## Host the signer

The signer is a Vite app that calls `startSignerRuntime` from `@space-uy/wdk-web-core/signer`. `apps/signer-example` is a complete one: copy it and replace its rules (`src/policy.ts`), its settings (`src/config.ts`) and its screens if you want your own. Build it as static files:

```sh
VITE_WDK_SEED_NAMESPACE=acme-wdk VITE_WDK_APP_NAME=Acme VITE_HOST_ORIGIN=https://app.example.com \
  pnpm --filter signer-example build   # → apps/signer-example/dist, static files
VITE_HOST_ORIGIN=https://app.example.com pnpm --filter signer-example preview   # serves the build with the production headers
```

`preview` reads `VITE_HOST_ORIGIN` itself, so pass the same value there: it sets the `frame-ancestors` it sends.

The example's settings are build-time (`VITE_*`, from the environment or an `.env.local` in `apps/signer-example`). `loadConfig` throws without `VITE_WDK_SEED_NAMESPACE`, and the page then tells the host the signer is misconfigured. The `build` script defaults the namespace to `example-wdk` so the example builds without any environment; a real signer sets its own.

| Variable | |
|---|---|
| `VITE_WDK_SEED_NAMESPACE` | **Required.** Derives the seed encryption labels, e.g. `acme-wdk`. Never change it. |
| `VITE_HOST_ORIGIN` | The site allowed to talk to the signer (default `http://localhost:5173`). |
| `VITE_WDK_APP_NAME` | Your app's name on the signer's screens and the passkey (default `Example Wallet`). |
| `VITE_WDK_CHAIN_ID` | The chain (default `11155111`, Sepolia). |
| `VITE_WDK_RPC_URL`, `VITE_WDK_BUNDLER_URL`, `VITE_WDK_PAYMASTER_URL`, `VITE_WDK_ENTRY_POINT_ADDRESS` | The ERC-4337 network. All four absent = no-network mode (create and sign only). Some but not all is an error. The entry point must be v0.7. |
| `VITE_WDK_GAS_MODE` | `sponsored` (default) or `token`. |
| `VITE_WDK_SPONSORSHIP_POLICY_ID` | Optional, for `sponsored`. |
| `VITE_WDK_PAYMASTER_ADDRESS`, `VITE_WDK_PAYMASTER_TOKEN`, `VITE_WDK_MAX_FEE` | Required for `token`: the paymaster, the token it takes and the highest fee, in the token's smallest unit. |
| `VITE_WDK_BACKUP_URL` | Present: seeds come from your backend and are cached on the device (`cached(fromBackend(provider), createIndexedDbSeedStore())`). Absent: the host sends the encrypted seed with every request (`fromRequest()`). |
| `VITE_WDK_ASSET_ADDRESS`, `VITE_WDK_ASSET_SYMBOL`, `VITE_WDK_ASSET_DECIMALS` | The one token the example rules let the wallet transfer (symbol default `TOKEN`, decimals default `6`). Without an address no rule exists, so every write is refused. |

Dev server only: `VITE_SIGNER_ORIGIN` (its public https origin when tunneled, e.g. through ngrok). `APPLE_APP_IDS` (a comma-separated `<TeamID>.<bundle id>` list) applies to every command: the dev server serves it and the build writes it, as `/.well-known/apple-app-site-association`.

## The signer's domain is permanent

- **Choose the signer's domain once** (e.g. `signer.example.com`) and keep it. Every user's passkey works only there. If the domain changes or is lost, their passkeys stop opening their wallets on the web.
- **Use a domain you'll control for good**: not a tunnel, preview or vendor URL. Losing it (expired registration, a hosting provider shutting down) locks users out of the web signer.
- **Staging and production need different domains, so different passkeys.** A staging passkey never works in production; test users must create their wallets again.
- **Native apps** must list the same domain (`webcredentials:<domain>` on iOS, `assetlinks.json` on Android). Changing it also means shipping new app builds.
- **If you ever must move**: the recovery phrase gets users back in (it doesn't depend on the domain), or have them unlock on the old domain while it still runs and encrypt the seed again with a passkey for the new one. Browsers with WebAuthn Related Origin Requests (`/.well-known/webauthn`) can also let other domains use the original rp id, but only while you still control the original domain.

### Sharing the passkey with a native app

On iOS, serve `/.well-known/apple-app-site-association` from the signer's domain with `{"webcredentials":{"apps":["<TeamID>.<bundle id>"]}}`, and list `webcredentials:<signer domain>` in the app's associated domains. Pass the same ids to `wdkSignerSecurity` as `appleAppIds` and it emits the file. Android uses `/.well-known/assetlinks.json`. The app then uses the same rp id and the same seed format to open the same seed.

## Supply chain

The signer runs with the seed in memory, so what gets installed matters as much as what we write. The workspace is set up with pnpm against compromised npm releases:

| | |
|---|---|
| `minimumReleaseAge: 2880` | In `pnpm-workspace.yaml`. pnpm never installs a version published less than two days ago, which is usually enough for a hijacked release to be caught and pulled. |
| `allowBuilds` | Dependencies run no install scripts unless listed. `esbuild` is listed as `false`: its prebuilt binary comes from the platform package. Approve a new one with `pnpm approve-builds` only when it really needs to build. |
| Pinned WDK | `@tetherto/*` are exact versions. Each WDK update is reviewed and released on its own, because WDK is still in beta. |
| Committed lockfile | `pnpm-lock.yaml` is committed; install with `pnpm install --frozen-lockfile` in CI. |
| `overrides` | Patched versions for advisories that reach us through other packages (`ws` through ethers, `minimatch` through eslint), each with its advisory in a comment. They apply to this workspace only. |
| `pnpm audit` · `pnpm outdated -r` | Run often, so updates never pile up for months. `pnpm outdated` already respects `minimumReleaseAge`. |

## Before production

- **Audit** of the signer, the seed format and the host ↔ signer message protocol (`packages/wdk-web-core/src/protocol`).
- **Pin WDK versions** and review every update: the signer runs WDK with the seed in memory. WDK is still in beta, and `@tetherto/wdk-policies` is a beta too.
- **Choose the signer's domain for good** (see above).
- **Send the headers** from `_headers` on your host; `frame-ancestors` doesn't work as a meta tag.
- **Write your own rules** (`policies.rules`). The example's rules allow one token's `transfer` and nothing else.
- **Keep the encrypted seed on your backend**, next to the account, and check on your backend the `ownerSignature` that `createWallet` returns over the challenge your backend issued.
- **Do not copy the host example's `localStorage`**: it stores the encrypted seed in the browser for the demo only.
- **End-to-end tests** in real browsers (create, sign, send, reveal), including Safari. The Playwright suite covers Chromium with a virtual passkey.
- Browsers or password managers without passkey PRF can't unlock (the SDK reports `unsupported`). In-app browsers usually lack passkeys altogether. Plan a fallback (a native app, or a different browser).
- **Never sign raw 32-byte data as a message.** The signer refuses a message whose UTF-8 encoding is exactly 32 bytes, and requires visible characters in messages and challenges.

## Reporting a security issue

See [SECURITY.md](SECURITY.md).

## License

Apache-2.0, like WDK.

## Team

Built by **SpaceDev**.
