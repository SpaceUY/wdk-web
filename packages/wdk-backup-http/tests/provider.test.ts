import { afterEach, describe, expect, it, vi } from 'vitest'
import { SeedDownloadError, createHttpBackupProvider } from '../src/index.js'

const SEED = 'v1.AAAA_-aa.BBBB_-bb'
const URL = 'https://backup.example/seed'

type Call = { url: string; init: RequestInit }

function stubFetch(respond: (call: Call) => Response | Promise<Response>): {
  fetchImpl: typeof fetch
  calls: Call[]
} {
  const calls: Call[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} }
    calls.push(call)
    return respond(call)
  }) as typeof fetch
  return { fetchImpl, calls }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function headersOf(call: Call): Headers {
  return new Headers(call.init.headers)
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(SeedDownloadError)
    return (error as SeedDownloadError).code
  }
  throw new Error('expected rejection')
}

afterEach(() => {
  vi.useRealTimers()
})

describe('downloadEncryptedKey', () => {
  it('GETs the url and returns the encrypted seed', async () => {
    const { fetchImpl, calls } = stubFetch(() => json({ encryptedSeed: SEED }))
    const provider = createHttpBackupProvider({ url: URL, fetchImpl })
    expect(await provider.downloadEncryptedKey()).toBe(SEED)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(URL)
    expect(calls[0]?.init.method).toBe('GET')
  })

  it('never sends cookies', async () => {
    const { fetchImpl, calls } = stubFetch(() => json({ encryptedSeed: SEED }))
    const provider = createHttpBackupProvider({ url: URL, fetchImpl })
    await provider.downloadEncryptedKey({ accessToken: 'tok' })
    expect(calls[0]?.init.credentials).toBe('omit')
  })

  it('sends Bearer authorization only when a token exists', async () => {
    const { fetchImpl, calls } = stubFetch(() => json({ encryptedSeed: SEED }))
    const provider = createHttpBackupProvider({ url: URL, fetchImpl })
    await provider.downloadEncryptedKey({ accessToken: 'tok-1' })
    await provider.downloadEncryptedKey({})
    await provider.downloadEncryptedKey()
    await provider.downloadEncryptedKey({ accessToken: '' })
    expect(headersOf(calls[0]!).get('Authorization')).toBe('Bearer tok-1')
    expect(headersOf(calls[1]!).has('Authorization')).toBe(false)
    expect(headersOf(calls[2]!).has('Authorization')).toBe(false)
    expect(headersOf(calls[3]!).has('Authorization')).toBe(false)
  })

  it('uses getAuthorization over the default and omits the header on null', async () => {
    const { fetchImpl, calls } = stubFetch(() => json({ encryptedSeed: SEED }))
    const getAuthorization = vi.fn((request: { accessToken?: string }) =>
      request.accessToken === 'skip' ? null : `Custom ${request.accessToken}`
    )
    const provider = createHttpBackupProvider({
      url: URL,
      fetchImpl,
      getAuthorization,
    })
    await provider.downloadEncryptedKey({ accessToken: 'abc' })
    await provider.downloadEncryptedKey({ accessToken: 'skip' })
    expect(headersOf(calls[0]!).get('Authorization')).toBe('Custom abc')
    expect(headersOf(calls[1]!).has('Authorization')).toBe(false)
    expect(getAuthorization).toHaveBeenCalledWith({ accessToken: 'abc' })
  })

  it('maps 401 and 403 to unauthorized', async () => {
    for (const status of [401, 403]) {
      const { fetchImpl } = stubFetch(() => new Response('', { status }))
      const provider = createHttpBackupProvider({ url: URL, fetchImpl })
      expect(await codeOf(provider.downloadEncryptedKey())).toBe(
        'unauthorized'
      )
    }
  })

  it('returns null on 404', async () => {
    const { fetchImpl } = stubFetch(() => new Response('', { status: 404 }))
    const provider = createHttpBackupProvider({ url: URL, fetchImpl })
    expect(await provider.downloadEncryptedKey()).toBeNull()
  })

  it('maps other failing statuses to network', async () => {
    for (const status of [400, 500, 503]) {
      const { fetchImpl } = stubFetch(() => new Response('', { status }))
      const provider = createHttpBackupProvider({ url: URL, fetchImpl })
      expect(await codeOf(provider.downloadEncryptedKey())).toBe('network')
    }
  })

  it('maps non-JSON, missing or malformed fields to invalid-response', async () => {
    const bodies: Array<() => Response> = [
      () => new Response('<html>nope</html>', { status: 200 }),
      () => json({}),
      () => json(null),
      () => json([SEED]),
      () => json({ encryptedSeed: 42 }),
      () => json({ encryptedSeed: '' }),
      () => json({ encryptedSeed: 'not-a-seed' }),
      () => json({ encryptedSeed: `v1.${'a'.repeat(1100)}.bb` }),
    ]
    for (const body of bodies) {
      const { fetchImpl } = stubFetch(body)
      const provider = createHttpBackupProvider({ url: URL, fetchImpl })
      expect(await codeOf(provider.downloadEncryptedKey())).toBe(
        'invalid-response'
      )
    }
  })

  it('maps a fetch rejection to network', async () => {
    const { fetchImpl } = stubFetch(() => {
      throw new TypeError('Failed to fetch')
    })
    const provider = createHttpBackupProvider({ url: URL, fetchImpl })
    expect(await codeOf(provider.downloadEncryptedKey())).toBe('network')
  })

  it('does not leak the seed, token or url in error messages', async () => {
    const { fetchImpl } = stubFetch(() => {
      throw new TypeError(`boom ${SEED} tok-secret ${URL}`)
    })
    const provider = createHttpBackupProvider({ url: URL, fetchImpl })
    try {
      await provider.downloadEncryptedKey({ accessToken: 'tok-secret' })
      throw new Error('expected rejection')
    } catch (error) {
      const message = (error as Error).message
      expect(message).not.toContain('tok-secret')
      expect(message).not.toContain(SEED)
      expect(message).not.toContain(URL)
    }
  })

  it('aborts after timeoutMs and reports timeout', async () => {
    vi.useFakeTimers()
    const { fetchImpl, calls } = stubFetch(
      ({ init }) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          )
        })
    )
    const provider = createHttpBackupProvider({
      url: URL,
      fetchImpl,
      timeoutMs: 500,
    })
    const pending = codeOf(provider.downloadEncryptedKey())
    await vi.advanceTimersByTimeAsync(499)
    expect(calls[0]?.init.signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(2)
    expect(await pending).toBe('timeout')
  })

  it('times out when the body never arrives', async () => {
    vi.useFakeTimers()
    const { fetchImpl } = stubFetch(({ init }) => {
      const body = new ReadableStream({
        start(controller) {
          init.signal?.addEventListener('abort', () =>
            controller.error(new DOMException('aborted', 'AbortError'))
          )
        },
      })
      return new Response(body, { status: 200 })
    })
    const provider = createHttpBackupProvider({
      url: URL,
      fetchImpl,
      timeoutMs: 100,
    })
    const pending = codeOf(provider.downloadEncryptedKey())
    await vi.advanceTimersByTimeAsync(101)
    expect(await pending).toBe('timeout')
  })

  it('does not time out a fast response and clears its timer', async () => {
    vi.useFakeTimers()
    const { fetchImpl } = stubFetch(() => json({ encryptedSeed: SEED }))
    const provider = createHttpBackupProvider({
      url: URL,
      fetchImpl,
      timeoutMs: 100,
    })
    expect(await provider.downloadEncryptedKey()).toBe(SEED)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('uploadEncryptedKey', () => {
  it('PUTs JSON { encryptedSeed } without cookies', async () => {
    const { fetchImpl, calls } = stubFetch(
      () => new Response(null, { status: 204 })
    )
    const provider = createHttpBackupProvider({ url: URL, fetchImpl })
    await provider.uploadEncryptedKey(SEED, { accessToken: 'tok-2' })
    const call = calls[0]!
    expect(call.url).toBe(URL)
    expect(call.init.method).toBe('PUT')
    expect(call.init.credentials).toBe('omit')
    expect(headersOf(call).get('Content-Type')).toBe('application/json')
    expect(headersOf(call).get('Authorization')).toBe('Bearer tok-2')
    expect(JSON.parse(call.init.body as string)).toEqual({
      encryptedSeed: SEED,
    })
  })

  it('omits Authorization without a token', async () => {
    const { fetchImpl, calls } = stubFetch(
      () => new Response(null, { status: 200 })
    )
    const provider = createHttpBackupProvider({ url: URL, fetchImpl })
    await provider.uploadEncryptedKey(SEED)
    expect(headersOf(calls[0]!).has('Authorization')).toBe(false)
  })

  it('maps 401/403 to unauthorized and other failures to network', async () => {
    const cases: Array<[number, string]> = [
      [401, 'unauthorized'],
      [403, 'unauthorized'],
      [404, 'not-found'],
      [500, 'network'],
    ]
    for (const [status, code] of cases) {
      const { fetchImpl } = stubFetch(() => new Response('', { status }))
      const provider = createHttpBackupProvider({ url: URL, fetchImpl })
      expect(await codeOf(provider.uploadEncryptedKey(SEED))).toBe(code)
    }
  })

  it('maps a fetch rejection to network', async () => {
    const { fetchImpl } = stubFetch(() => {
      throw new TypeError('Failed to fetch')
    })
    const provider = createHttpBackupProvider({ url: URL, fetchImpl })
    expect(await codeOf(provider.uploadEncryptedKey(SEED))).toBe('network')
  })

  it('aborts after timeoutMs and reports timeout', async () => {
    vi.useFakeTimers()
    const { fetchImpl } = stubFetch(
      ({ init }) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          )
        })
    )
    const provider = createHttpBackupProvider({
      url: URL,
      fetchImpl,
      timeoutMs: 50,
    })
    const pending = codeOf(provider.uploadEncryptedKey(SEED))
    await vi.advanceTimersByTimeAsync(51)
    expect(await pending).toBe('timeout')
  })
})
