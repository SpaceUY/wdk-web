import type { SeedRequest } from '@spaceuy/wdk-web-core'
import { SeedDownloadError } from './errors.js'

export type HttpBackupProviderOptions = {
  url: string
  getAuthorization?: (request: SeedRequest) => string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export type HttpBackupProvider = {
  uploadEncryptedKey(encryptedSeed: string, request?: SeedRequest): Promise<void>
  downloadEncryptedKey(request?: SeedRequest): Promise<string | null>
}

const DEFAULT_TIMEOUT_MS = 10_000
const MAX_ENCRYPTED_SEED_LENGTH = 1024
const ENCRYPTED_SEED_PATTERN = /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

function isEncryptedSeed(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_ENCRYPTED_SEED_LENGTH &&
    ENCRYPTED_SEED_PATTERN.test(value)
  )
}

function defaultAuthorization(request: SeedRequest): string | null {
  return request.accessToken ? `Bearer ${request.accessToken}` : null
}

function errorForStatus(status: number): SeedDownloadError {
  if (status === 401 || status === 403)
    return new SeedDownloadError('unauthorized')
  if (status === 404) return new SeedDownloadError('not-found')
  return new SeedDownloadError('network')
}

async function readEncryptedSeed(response: Response): Promise<string> {
  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    // Re-thrown so the caller can tell an aborted body read from bad JSON.
    if (error instanceof DOMException && error.name === 'AbortError')
      throw error
    throw new SeedDownloadError('invalid-response')
  }
  const encryptedSeed =
    typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as { encryptedSeed?: unknown }).encryptedSeed
      : undefined
  if (!isEncryptedSeed(encryptedSeed))
    throw new SeedDownloadError('invalid-response')
  return encryptedSeed
}

export function createHttpBackupProvider(
  options: HttpBackupProviderOptions
): HttpBackupProvider {
  const { url, getAuthorization = defaultAuthorization } = options
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  // One request: attach auth, no cookies, abort after timeoutMs (covering the
  // body read too). Errors are mapped to SeedDownloadError; none of them carry
  // the url, token or seed.
  async function run<T>(
    method: 'GET' | 'PUT',
    request: SeedRequest,
    body: string | undefined,
    handle: (response: Response) => Promise<T>
  ): Promise<T> {
    const fetchImpl = options.fetchImpl ?? fetch
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const authorization = getAuthorization(request)
    if (authorization !== null) headers.Authorization = authorization

    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    try {
      let response: Response
      try {
        response = await fetchImpl(url, {
          method,
          headers,
          body,
          credentials: 'omit',
          cache: 'no-store',
          signal: controller.signal,
        })
      } catch {
        throw new SeedDownloadError(timedOut ? 'timeout' : 'network')
      }
      return await handle(response)
    } catch (error) {
      if (error instanceof SeedDownloadError) throw error
      throw new SeedDownloadError(timedOut ? 'timeout' : 'network')
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async uploadEncryptedKey(encryptedSeed, request = {}) {
      await run('PUT', request, JSON.stringify({ encryptedSeed }), async (response) => {
        if (!response.ok) throw errorForStatus(response.status)
      })
    },

    async downloadEncryptedKey(request = {}) {
      return run('GET', request, undefined, async (response) => {
        if (response.status === 404) return null
        if (!response.ok) throw errorForStatus(response.status)
        return readEncryptedSeed(response)
      })
    },
  }
}
