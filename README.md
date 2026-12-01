# wdk-web

Self-custody wallets for websites, built on [Tether's WDK](https://github.com/tetherto). The user unlocks with Face ID, Touch ID or Windows Hello, and there's no seed phrase to write down.

- **Signer** (`signer/`): a static page you host on **its own origin** (e.g. `signer.example.com`). It runs WDK, owns the passkey and draws its own confirmation screens. The seed only exists in its memory, for one action at a time.
- **SDK** (`src/`, published as the npm package): what your site imports. It has no dependencies, never loads WDK and never sees the seed. It embeds the signer in a modal `<dialog>` (an iframe) and opens it as a popup to create the wallet, because Safari won't create a passkey inside a cross-origin iframe.

> Status: proof of concept, working end to end on Sepolia (create, sign, send with gas paid in a token through a paymaster). Not audited. See [Before production](#before-production).

## How the seed is kept

1. WDK generates a random 24-word seed inside the signer.
2. The passkey's [PRF extension](https://w3c.github.io/webauthn/#prf-extension) returns 32 secret bytes. HKDF-SHA256 turns them into an AES-256-GCM key, which encrypts the seed.
3. Only the encrypted copy leaves the signer. Your site stores it, for example on your backend, and passes it back for every signature. Without the passkey it's useless, so storing it doesn't make you custodial.
4. Any device where the passkey syncs (iCloud Keychain, Google Password Manager) can open it. A native app can open it too, if the signer's domain lists the app.

The wallet is a Safe smart account (ERC-4337), so gas can be paid in a token through a paymaster.

### Encrypted seed format

`v1.<iv>.<ciphertext+tag>`, base64url, AES-256-GCM. Every label comes from your **seed namespace**:

| | Value |
|---|---|
| PRF input | `sha256("<namespace>-seed-v1")` |
| HKDF-SHA256 salt / info | `"<namespace>"` / `"<namespace>-seed-wrap-v1"` |
| AES-GCM additional data | `"<namespace>-seed-v1"` |

`test/seed.test.ts` has a known-answer vector, so other implementations (e.g. a React Native app) can check they produce exactly the same bytes.

> **Pick a namespace once and never change it.** A different namespace derives different keys: existing users could no longer open their seeds.

## Use the SDK

```ts
import { createWdkWeb, WdkWebError } from 'wdk-web'

const wallet = createWdkWeb({ signerOrigin: 'https://signer.example.com', name: 'Acme' })

const info = await wallet.ready // { supported, canSend, chainId }

// Call it straight from a click handler (popup blockers).
const created = await wallet.createWallet({
  label: user.email, // the passkey's name in the OS
  getChallenge: () => api.getWalletChallenge(), // { message, nonce } from your backend
})
// created: { address, addressKind, signature, nonce, encryptedSeed }
// Verify `signature` over the challenge on your backend, then store `encryptedSeed` with the user.

const signed = await wallet.signMessage({ message: 'Hello', expectedAddress: created.address, encryptedSeed })

const sent = await wallet.sendTransfer({
  to: '0x…',
  amount: '1.5', // in the paymaster token
  expectedAddress: created.address,
  encryptedSeed,
  onSent: (s) => console.log('in the mempool', s.userOpHash),
})
```

Settings, at any time (e.g. a "Back up your wallet" button):

```ts
// Face ID, then the 24 words on the signer's own screen. They never reach your page: this resolves
// with nothing once the user closes them.
await wallet.revealRecoveryPhrase({ expectedAddress: created.address, encryptedSeed })
```

Errors are `WdkWebError` with a `code`: `unsupported` (no passkey PRF here: send the user elsewhere), `rejected` (the user cancelled, or a check failed), `popup-blocked`, `closed`, `no-network-config`.

`expectedAddress` makes the signer refuse to act if the user picks another wallet's passkey.

## Host the signer

```sh
pnpm install
VITE_WDK_SEED_NAMESPACE=acme-wdk VITE_WDK_APP_NAME=Acme VITE_HOST_ORIGIN=https://app.example.com \
  pnpm build:signer        # → dist/signer, static files
pnpm dev:signer            # dev server on http://localhost:5174
```

The settings are build-time (`VITE_*`, from the environment or `.env.local`):

| Variable | |
|---|---|
| `VITE_WDK_SEED_NAMESPACE` | **Required.** Derives the seed encryption labels, e.g. `acme-wdk`. Never change it. |
| `VITE_HOST_ORIGIN` | The site allowed to talk to the signer (default `http://localhost:5173`). |
| `VITE_WDK_APP_NAME` | Your app's name on the signer's screens and the passkey (default `Wallet`). |
| `VITE_WDK_UNSUPPORTED_HINT` | Optional line on the "can't unlock here" screen, e.g. "Use the Acme app to move funds." |
| `VITE_WDK_RPC_URL`, `VITE_WDK_BUNDLER_URL`, `VITE_WDK_PAYMASTER_URL`, `VITE_WDK_PAYMASTER_ADDRESS`, `VITE_WDK_ENTRY_POINT_ADDRESS`, `VITE_WDK_PAYMASTER_TOKEN_ADDRESS`, `VITE_WDK_TRANSFER_MAX_FEE` | ERC-4337 network. Without them the signer can create wallets and sign messages, but not send. |
| `VITE_WDK_CHAIN_ID`, `VITE_WDK_SAFE_MODULES_VERSION` | Optional (default Sepolia, `0.3.0`). |

Dev server only: `VITE_SIGNER_ORIGIN` (its public https origin when tunneled, e.g. through ngrok) and `APPLE_APP_IDS` (`<TeamID>.<bundle id>` list served as `/.well-known/apple-app-site-association`).

### Security headers

The build adds a strict Content-Security-Policy to the page (`default-src 'none'`, only the signer's own
scripts, `connect-src` limited to the RPC, bundler and paymaster you configured) and writes
`dist/signer/_headers` (Netlify / Cloudflare Pages format) with the full set:

- `Content-Security-Policy` including `frame-ancestors <VITE_HOST_ORIGIN>`: only your site can embed
  the signer. This part only works as an HTTP header, so **your host must send it**. On another host
  (nginx, S3 + CloudFront, …), copy the headers from `_headers`.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, a restrictive `Permissions-Policy`.
- No `Cross-Origin-Opener-Policy`: the creation popup needs `window.opener` to answer your site.

`pnpm preview:signer` serves the build with those headers, to test it locally.

## The signer's domain is permanent

A passkey belongs to one domain, its rp id: the signer's hostname. That has consequences to settle
**before launch**:

- **Choose the production signer domain once** (e.g. `signer.example.com`) and keep it. Every user's
  passkey works only there. If the domain changes or is lost, their passkeys stop opening their wallets
  on the web.
- **Use a domain you'll control for good**: not a tunnel, preview or vendor URL. Losing it (expired
  registration, a hosting provider shutting down) locks users out of the web signer.
- **Staging and production need different domains, so different passkeys.** A staging passkey never
  works in production; test users must create their wallets again.
- **Native apps** must list the same domain (`webcredentials:<domain>` on iOS, `assetlinks.json` on
  Android). Changing it also means shipping new app builds.
- **If you ever must move**: the recovery phrase gets users back in (it doesn't depend on the domain),
  or have them unlock on the old domain while it still runs and encrypt the seed again with a passkey
  for the new one. Browsers with WebAuthn Related Origin Requests (`/.well-known/webauthn`) can also
  let other domains use the original rp id, but only while you still control the original domain.

### Sharing the passkey with a native app

On iOS, serve `/.well-known/apple-app-site-association` from the signer's domain with `{"webcredentials":{"apps":["<TeamID>.<bundle id>"]}}`, and list `webcredentials:<signer domain>` in the app's associated domains. Android uses `/.well-known/assetlinks.json`. The app then uses the same rp id and the same seed format to open the same seed.

## Develop

```sh
pnpm test        # vitest: seed crypto (known-answer vector), config, security headers, token math, origin checks
pnpm typecheck
pnpm build       # the SDK → dist/sdk (JS + .d.ts)
```

## The seed in memory

Signing with an Ethereum key (secp256k1) needs the key in JavaScript memory while it signs; no browser
API can sign with it otherwise. The signer keeps that window as short as it can:

- It decrypts the seed only after the user confirms with their passkey, for that one action.
- WDK is disposed right after (it wipes its key bytes). The plain seed is never stored, logged or sent
  to the host.
- A revealed recovery phrase is wiped from the screen when the user is done, after 3 minutes, when the
  page is hidden, or when the host closes the dialog.
- JavaScript strings can't be zeroed. Dropping every reference is the most a page can do.

That's why the security headers matter: the real defense is that no script but the signer's own can
ever run in it.

## Before production

- **Audit** of the signer, the seed format and the host ↔ signer message protocol (`src/protocol.ts`).
- **Pin WDK versions** and review every update: the signer runs WDK with the seed in memory. WDK is
  still in beta.
- **Choose the signer's domain for good** (see above).
- **Send the headers** from `_headers` on your host; `frame-ancestors` doesn't work as a meta tag.
- **End-to-end tests** in real browsers (create, sign, send, reveal), including Safari. The unit tests
  cover the seed crypto, config, headers, token math and origin checks, not the UI flows.
- Browsers or password managers without passkey PRF can't unlock (the SDK reports `unsupported`). Plan
  a fallback (a native app, or a different browser).

## License

Apache-2.0, like WDK.
