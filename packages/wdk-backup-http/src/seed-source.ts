import type { SeedSource } from '@space-uy/wdk-web-core'
import { SeedDownloadError } from './errors.js'
import type { HttpBackupProvider } from './provider.js'

export function fromBackend(provider: HttpBackupProvider): SeedSource {
  return {
    async load({ request }) {
      const encryptedSeed = await provider.downloadEncryptedKey(request)
      if (encryptedSeed === null) throw new SeedDownloadError('not-found')
      return encryptedSeed
    },
    async save({ safeAddress, encryptedSeed, request }) {
      await provider.uploadEncryptedKey(encryptedSeed, request, safeAddress)
    },
  }
}
