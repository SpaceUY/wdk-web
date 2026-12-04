import type { SeedRequest } from '@space-uy/wdk-web-core'
import { SeedDownloadError } from './errors.js'

export type HttpBackupProviderOptions = {
  url: string
  getAuthorization?: (request: SeedRequest) => string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export type HttpBackupProvider = {
  // With safeAddress the body is { safeAddress, encryptedSeed }, so the backend
  // knows which wallet the seed belongs to.
  uploadEncryptedKey(
    encryptedSeed: string,
    request?: SeedRequest,
    safeAddress?: string
  ): Promise<void>
  downloadEncryptedKey(request?: SeedRequest): Promise<string | null>
}

const DEFAULT_TIMEOUT_MS = 10_000
const MAX_TIMER_MS = 2 ** 31 - 1
const MAX_RESPONSE_BYTES = 64 * 1024
const INVALID_URL_MESSAGE =
  'The seed backup url must use https (http is allowed only on localhost).'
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

function resolveTimeoutMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    return DEFAULT_TIMEOUT_MS
  return Math.min(value, MAX_TIMER_MS)
}

function parseUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null
  try {
    return new URL(value)
  } catch {
    return null
  }
}

function assertSafeUrl(value: unknown): void {
  const parsed = parseUrl(value)
  const isLocalhost =
    parsed !== null &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  if (
    parsed === null ||
    !(parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLocalhost))
  )
    throw new Error(INVALID_URL_MESSAGE)
}

// Reads at most MAX_RESPONSE_BYTES of the body; anything larger is refused
// without buffering more. Read failures other than the cap propagate raw so
// `run` maps them to network or timeout.
async function readBodyText(response: Response): Promise<string> {
  const declared = Number(response.headers.get('Content-Length'))
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    void response.body?.cancel().catch(() => undefined)
    throw new SeedDownloadError('invalid-response')
  }
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_RESPONSE_BYTES) {
      void reader.cancel().catch(() => undefined)
      throw new SeedDownloadError('invalid-response')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

async function readEncryptedSeed(response: Response): Promise<string> {
  const text = await readBodyText(response)
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new SeedDownloadError('invalid-response')
    throw error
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
  assertSafeUrl(url)
  const timeoutMs = resolveTimeoutMs(options.timeoutMs)

  // One request: attach auth, no cookies, no redirects, abort after timeoutMs (covering the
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
    // The callback sees the token, so its errors are never surfaced.
    let authorization: string | null
    try {
      if (request === null || typeof request !== 'object')
        throw new TypeError('invalid request')
      authorization = getAuthorization(request)
    } catch {
      throw new SeedDownloadError('network')
    }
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
          redirect: 'error',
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
    async uploadEncryptedKey(encryptedSeed, request = {}, safeAddress) {
      const body = JSON.stringify(
        safeAddress === undefined
          ? { encryptedSeed }
          : { safeAddress, encryptedSeed }
      )
      await run('PUT', request, body, async (response) => {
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
