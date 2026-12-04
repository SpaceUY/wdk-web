# @space-uy/wdk-backup-http

A seed source for the signer that keeps encrypted seeds on your backend, over HTTP. The backend only ever sees the encrypted seed (`v1.<iv>.<ciphertext+tag>`), which is useless without the user's passkey. Depends on `@space-uy/wdk-web-core` for types only.

Version 0.2.1. Install it from npm (`pnpm add @space-uy/wdk-backup-http`), or use it from this workspace (`"@space-uy/wdk-backup-http": "workspace:*"`) or from the tarballs of a GitHub release.

`@space-uy/wdk-web-core` is a peer dependency: install it next to this package.

## Use

In the signer, instead of `fromRequest()`:

```ts
import { createHttpBackupProvider, fromBackend } from '@space-uy/wdk-backup-http'
import { cached, startSignerRuntime } from '@space-uy/wdk-web-core/signer'
import { createIndexedDbSeedStore } from '@space-uy/wdk-web-passkey'

const provider = createHttpBackupProvider({ url: 'https://api.example.com/wallet/seed' })

startSignerRuntime({
  // …the rest of the runtime's settings
  seedSource: cached(fromBackend(provider), createIndexedDbSeedStore()),
})
```

On your site, pass an access token instead of the encrypted seed; the signer sends it to your backend as `Authorization: Bearer <token>`:

```ts
await wallet.signMessage({
  message: 'Hello',
  expectedAddress: safeAddress,
  getAccessToken: () => auth.getToken(),
})
```

When the wallet is created, the signer uploads its first backup with a `PUT`. Pass `getAccessToken` to `createWallet` so that upload carries the same `Authorization: Bearer <token>` header and your backend can tell whose seed it is; the body also names the wallet's Safe address:

```ts
const created = await wallet.createWallet({
  label: 'My wallet',
  getChallenge: () => api.getChallenge(),
  getAccessToken: () => auth.getToken(),
})
```

Without `getAccessToken` the upload has no `Authorization` header, so a backend that requires a token answers 401 and the creation fails (the signer keeps no local copy of a wallet the host never learned).

Add the backup URL to the signer's CSP (`endpoints` of `wdkSignerSecurity`), or the browser blocks the call.

## API

`createHttpBackupProvider(options)` returns an `HttpBackupProvider`:

| Option | |
|---|---|
| `url` | Required. https, or http on `localhost` / `127.0.0.1`. Throws otherwise. |
| `getAuthorization(request)` | The `Authorization` header value for a `SeedRequest` (`{ encryptedSeed?, accessToken? }`), or `null` for none. Default: `Bearer <accessToken>`. |
| `timeoutMs` | Per request, body read included (default 10000). |
| `fetchImpl` | A `fetch` replacement, for tests. |

| Method | |
|---|---|
| `downloadEncryptedKey(request?)` | `GET url`. Resolves with the encrypted seed, or `null` on 404. |
| `uploadEncryptedKey(encryptedSeed, request?, safeAddress?)` | `PUT url` with `{ "safeAddress": "0x…", "encryptedSeed": "…" }`; `safeAddress` is left out when not given. `fromBackend(...).save` always gives it. |

The endpoint answers the GET with JSON `{ "encryptedSeed": "v1.…" }` (at most 64 KiB, and the seed itself at most 1024 characters). Requests send no cookies, follow no redirects and are never cached.

`fromBackend(provider)` returns a `SeedSource` (`load` and `save`) for the runtime. A missing seed throws `SeedDownloadError('not-found')`.

Errors are `SeedDownloadError` with a `code`: `unauthorized` (401, 403), `not-found` (404), `network`, `invalid-response`, `timeout`. They never carry the URL, the token or the seed.
