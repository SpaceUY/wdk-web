# wdk-web

Self-custody wallets for websites, built on [Tether's WDK](https://github.com/tetherto). The user unlocks with Face ID, Touch ID or Windows Hello, and there's no seed phrase to write down.

It is split into a **signer**, a page you host on its own origin, and an **SDK** your site imports. The signer runs WDK, owns the passkey and draws its own confirmation screens. The SDK embeds the signer in a modal `<dialog>` (an iframe) and opens it as a popup to create the wallet, because Safari won't create a passkey inside a cross-origin iframe. The SDK never loads WDK and never sees the seed.

> Status: proof of concept. Not audited. See [Before production](#before-production).

## Packages

| Package | What it is |
|---|---|
| [`@space-uy/wdk-web-core`](packages/wdk-web-core) | The host SDK (`createWdkWeb`), the host ↔ signer message protocol, the signer runtime (`@space-uy/wdk-web-core/signer`) and the security headers and Vite plugin (`@space-uy/wdk-web-core/build`). |
| [`@space-uy/wdk-web-passkey`](packages/wdk-web-passkey) | Passkey + PRF, the encrypted seed format and a local IndexedDB store. No runtime dependencies. |
| [`@space-uy/wdk-backup-http`](packages/wdk-backup-http) | A seed source that keeps encrypted seeds on your backend over HTTP. Depends on core for types only. |

All three are published to npm under the `@space-uy` scope (version 0.3.0); the tarballs attached to a GitHub release and this workspace work too. Two example apps show how they fit together:

- [`apps/signer-example`](apps/signer-example): a signer page, configured with `VITE_*` variables.
- [`apps/host-example`](apps/host-example): a site that creates a wallet, signs a message, sends an asset and shows the recovery phrase.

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

The checks for the whole workspace:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm check:agnostic
```

`pnpm e2e` runs the Playwright tests in `apps/e2e` (they need Playwright's browsers installed).

## How the seed is kept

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

Dev server only: `VITE_SIGNER_ORIGIN` (its public https origin when tunneled, e.g. through ngrok) and `APPLE_APP_IDS` (a comma-separated `<TeamID>.<bundle id>` list served as `/.well-known/apple-app-site-association`).

### Rules: with none, every write is refused

The signer decodes every call it is asked to execute (ERC-20 transfer and approve, ERC-4626 deposit and redeem, ERC-7540 request-redeem by default) and checks the batch against the rules you pass as `policies.rules`, in the format of `@tetherto/wdk-policies`. A batch with one call it cannot decode is refused as a whole. Unknown calls are refused. An empty `rules` list refuses every write. Nothing the host sends can add a rule.

### Security headers

The build adds a strict Content-Security-Policy to the page (`default-src 'none'`, only the signer's own scripts, `connect-src` limited to the RPC, bundler, paymaster and backup URL you configured) and writes `dist/_headers` (Netlify / Cloudflare Pages format) with the full set:

- `Content-Security-Policy` including `frame-ancestors <VITE_HOST_ORIGIN>`: only your site can embed the signer. This part only works as an HTTP header, so **your host must send it**. On another host (nginx, S3 + CloudFront, …), copy the headers from `_headers`.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, a restrictive `Permissions-Policy`.
- No `Cross-Origin-Opener-Policy`: the creation popup needs `window.opener` to answer your site.

The Vite plugin `wdkSignerSecurity` from `@space-uy/wdk-web-core/build` does this; see [its README](packages/wdk-web-core/README.md#build-security-headers-and-the-vite-plugin).

## The signer's domain is permanent

- **Choose the signer's domain once** (e.g. `signer.example.com`) and keep it. Every user's passkey works only there. If the domain changes or is lost, their passkeys stop opening their wallets on the web.
- **Use a domain you'll control for good**: not a tunnel, preview or vendor URL. Losing it (expired registration, a hosting provider shutting down) locks users out of the web signer.
- **Staging and production need different domains, so different passkeys.** A staging passkey never works in production; test users must create their wallets again.
- **Native apps** must list the same domain (`webcredentials:<domain>` on iOS, `assetlinks.json` on Android). Changing it also means shipping new app builds.
- **If you ever must move**: the recovery phrase gets users back in (it doesn't depend on the domain), or have them unlock on the old domain while it still runs and encrypt the seed again with a passkey for the new one. Browsers with WebAuthn Related Origin Requests (`/.well-known/webauthn`) can also let other domains use the original rp id, but only while you still control the original domain.

### Sharing the passkey with a native app

On iOS, serve `/.well-known/apple-app-site-association` from the signer's domain with `{"webcredentials":{"apps":["<TeamID>.<bundle id>"]}}`, and list `webcredentials:<signer domain>` in the app's associated domains. Pass the same ids to `wdkSignerSecurity` as `appleAppIds` and it emits the file. Android uses `/.well-known/assetlinks.json`. The app then uses the same rp id and the same seed format to open the same seed.

## The seed in memory

Signing with an Ethereum key (secp256k1) needs the key in JavaScript memory while it signs; no browser API can sign with it otherwise. The signer keeps that window as short as it can:

- It decrypts the seed only after the user confirms with their passkey, for that one action.
- WDK is disposed right after (it wipes its key bytes). The plain seed is never stored, logged or sent to the host.
- A revealed recovery phrase is wiped from the screen when the user is done, after 3 minutes (`revealTimeoutMs`), when the page is hidden, or when the host closes the dialog.
- If the host closes the dialog (`cancel-request`) while a passkey prompt is open, nothing is shown, signed, sent or revealed when the prompt resolves.
- JavaScript strings can't be zeroed. Dropping every reference is the most a page can do.

That's why the security headers matter: the real defense is that no script but the signer's own can ever run in it.

## Before production

- **Audit** of the signer, the seed format and the host ↔ signer message protocol (`packages/wdk-web-core/src/protocol`).
- **Pin WDK versions** and review every update: the signer runs WDK with the seed in memory. WDK is still in beta, and `@tetherto/wdk-policies` is a beta too.
- **Choose the signer's domain for good** (see above).
- **Send the headers** from `_headers` on your host; `frame-ancestors` doesn't work as a meta tag.
- **Write your own rules** (`policies.rules`). The example's rules allow one token's `transfer` and nothing else.
- **Keep the encrypted seed on your backend**, next to the account, and check on your backend the `ownerSignature` that `createWallet` returns over the challenge your backend issued.
- **Do not copy the host example's `localStorage`**: it stores the encrypted seed in the browser for the demo only.
- **End-to-end tests** in real browsers (create, sign, send, reveal), including Safari.
- Browsers or password managers without passkey PRF can't unlock (the SDK reports `unsupported`). Plan a fallback (a native app, or a different browser).
- **Never sign raw 32-byte data as a message.** The signer refuses a message whose UTF-8 encoding is exactly 32 bytes, and requires visible characters in messages and challenges.

## Reporting a security issue

See [SECURITY.md](SECURITY.md).

## License

Apache-2.0, like WDK.
