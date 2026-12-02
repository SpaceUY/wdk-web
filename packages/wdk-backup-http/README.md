# @spaceuy/wdk-backup-http

A seed source for the signer that keeps encrypted seeds on your backend, over HTTP. The backend only ever sees the encrypted seed (`v1.<iv>.<ciphertext+tag>`), which is useless without the user's passkey. Depends on `@spaceuy/wdk-web-core` for types only.

Version 0.2.0, `private: true`: use it from this workspace (`"@spaceuy/wdk-backup-http": "workspace:*"`).

## Use

In the signer, instead of `fromRequest()`:

```ts
import { createHttpBackupProvider, fromBackend } from '@spaceuy/wdk-backup-http'
import { cached, startSignerRuntime } from '@spaceuy/wdk-web-core/signer'
import { createIndexedDbSeedStore } from '@spaceuy/wdk-web-passkey'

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
| `uploadEncryptedKey(encryptedSeed, request?)` | `PUT url` with `{ "encryptedSeed": "…" }`. |

The endpoint answers the GET with JSON `{ "encryptedSeed": "v1.…" }` (at most 64 KiB, and the seed itself at most 1024 characters). Requests send no cookies, follow no redirects and are never cached.

`fromBackend(provider)` returns a `SeedSource` (`load` and `save`) for the runtime. A missing seed throws `SeedDownloadError('not-found')`.

Errors are `SeedDownloadError` with a `code`: `unauthorized` (401, 403), `not-found` (404), `network`, `invalid-response`, `timeout`. They never carry the URL, the token or the seed.
