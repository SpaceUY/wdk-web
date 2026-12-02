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

  it('PUTs JSON { safeAddress, encryptedSeed } when given the Safe address', async () => {
    const { fetchImpl, calls } = stubFetch(
      () => new Response(null, { status: 204 })
    )
    const provider = createHttpBackupProvider({ url: URL, fetchImpl })
    const safeAddress = '0x6b87C33dF02111f0c27E47DbBF36D456dF48e3c0'
    await provider.uploadEncryptedKey(SEED, { accessToken: 'tok-3' }, safeAddress)
    expect(headersOf(calls[0]!).get('Authorization')).toBe('Bearer tok-3')
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      safeAddress,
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

describe('hardening (T-003 review)', () => {
  const SECRET = 'tok-secret-123'

  describe('M-1 callback errors', () => {
    it('maps a getAuthorization throw to network without leaking', async () => {
      const { fetchImpl, calls } = stubFetch(() => json({ encryptedSeed: SEED }))
      const provider = createHttpBackupProvider({
        url: URL,
        fetchImpl,
        getAuthorization: (request) => {
          throw new Error(`bad token ${request.accessToken}`)
        },
      })
      for (const run of [
        () => provider.downloadEncryptedKey({ accessToken: SECRET }),
        () => provider.uploadEncryptedKey(SEED, { accessToken: SECRET }),
      ]) {
        try {
          await run()
          throw new Error('expected rejection')
        } catch (error) {
          expect(error).toBeInstanceOf(SeedDownloadError)
          expect((error as SeedDownloadError).code).toBe('network')
          expect((error as Error).message).not.toContain(SECRET)
          expect((error as Error).message).not.toContain('bad token')
        }
      }
      expect(calls).toHaveLength(0)
    })

    it('maps a null request to network and sends nothing', async () => {
      const { fetchImpl, calls } = stubFetch(() => json({ encryptedSeed: SEED }))
      for (const getAuthorization of [undefined, () => null]) {
        const provider = createHttpBackupProvider({
          url: URL,
          fetchImpl,
          getAuthorization,
        })
        expect(
          await codeOf(provider.downloadEncryptedKey(null as never))
        ).toBe('network')
        expect(
          await codeOf(provider.uploadEncryptedKey(SEED, null as never))
        ).toBe('network')
      }
      expect(calls).toHaveLength(0)
    })
  })

  describe('M-2 timeoutMs', () => {
    const neverResolves = ({ init }: Call) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError'))
        )
      })

    it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY, '100' as never])(
      'falls back to the 10 s default for %s',
      async (timeoutMs) => {
        vi.useFakeTimers()
        const { fetchImpl, calls } = stubFetch(neverResolves)
        const provider = createHttpBackupProvider({ url: URL, fetchImpl, timeoutMs })
        const pending = codeOf(provider.downloadEncryptedKey())
        await vi.advanceTimersByTimeAsync(9_999)
        expect(calls[0]?.init.signal?.aborted).toBe(false)
        await vi.advanceTimersByTimeAsync(2)
        expect(await pending).toBe('timeout')
      }
    )

    it('clamps huge values to 2^31-1 instead of firing immediately', async () => {
      vi.useFakeTimers()
      const { fetchImpl, calls } = stubFetch(neverResolves)
      const provider = createHttpBackupProvider({
        url: URL,
        fetchImpl,
        timeoutMs: 2 ** 40,
      })
      const pending = codeOf(provider.downloadEncryptedKey())
      await vi.advanceTimersByTimeAsync(60_000)
      expect(calls[0]?.init.signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(2 ** 31 - 1)
      expect(await pending).toBe('timeout')
    })
  })

  describe('M-3 body read failures', () => {
    it('maps a non-SyntaxError body failure to network', async () => {
      const { fetchImpl } = stubFetch(() => {
        const body = new ReadableStream({
          start(controller) {
            controller.error(new TypeError(`reset ${SECRET}`))
          },
        })
        return new Response(body, { status: 200 })
      })
      const provider = createHttpBackupProvider({ url: URL, fetchImpl })
      try {
        await provider.downloadEncryptedKey({ accessToken: SECRET })
        throw new Error('expected rejection')
      } catch (error) {
        expect((error as SeedDownloadError).code).toBe('network')
        expect((error as Error).message).not.toContain(SECRET)
      }
    })

    it('still maps bad JSON (SyntaxError) to invalid-response', async () => {
      const { fetchImpl } = stubFetch(() => new Response('{oops', { status: 200 }))
      const provider = createHttpBackupProvider({ url: URL, fetchImpl })
      expect(await codeOf(provider.downloadEncryptedKey())).toBe('invalid-response')
    })
  })

  describe('M-4 response size cap', () => {
    const CAP = 64 * 1024

    function endlessBody(): { body: ReadableStream<Uint8Array>; stats: { pulled: number; cancelled: boolean } } {
      const stats = { pulled: 0, cancelled: false }
      const chunk = new Uint8Array(8 * 1024).fill(0x20)
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            stats.pulled += 1
            controller.enqueue(chunk)
          },
          cancel() {
            stats.cancelled = true
          },
        },
        { highWaterMark: 0 }
      )
      return { body, stats }
    }

    it('refuses a declared Content-Length above 64 KiB without reading the body', async () => {
      const { body, stats } = endlessBody()
      const { fetchImpl } = stubFetch(
        () =>
          new Response(body, {
            status: 200,
            headers: { 'Content-Length': String(CAP + 1) },
          })
      )
      const provider = createHttpBackupProvider({ url: URL, fetchImpl })
      expect(await codeOf(provider.downloadEncryptedKey())).toBe('invalid-response')
      expect(stats.pulled).toBe(0)
    })

    it('stops reading an unbounded body at the cap and cancels it', async () => {
      const { body, stats } = endlessBody()
      const { fetchImpl } = stubFetch(() => new Response(body, { status: 200 }))
      const provider = createHttpBackupProvider({ url: URL, fetchImpl })
      expect(await codeOf(provider.downloadEncryptedKey())).toBe('invalid-response')
      // 8 KiB chunks: the 9th crosses 64 KiB. No further pulls after that.
      expect(stats.pulled).toBeLessThanOrEqual(10)
      expect(stats.cancelled).toBe(true)
    })

    it('accepts a valid seed in a body under the cap, with or without Content-Length', async () => {
      const text = JSON.stringify({ encryptedSeed: SEED })
      const { fetchImpl } = stubFetch(
        () =>
          new Response(text, {
            status: 200,
            headers: { 'Content-Length': String(text.length) },
          })
      )
      const provider = createHttpBackupProvider({ url: URL, fetchImpl })
      expect(await provider.downloadEncryptedKey()).toBe(SEED)
    })

    it('counts bytes, not characters, against the cap', async () => {
      // 40k two-byte characters = 80 KB > 64 KiB but only 40k characters.
      const padded = JSON.stringify({ encryptedSeed: SEED, pad: 'é'.repeat(40_000) })
      const { fetchImpl } = stubFetch(() => new Response(padded, { status: 200 }))
      const provider = createHttpBackupProvider({ url: URL, fetchImpl })
      expect(await codeOf(provider.downloadEncryptedKey())).toBe('invalid-response')
    })
  })

  describe('M-5 url and redirects', () => {
    it.each([
      'http://backup.example/seed',
      'ftp://backup.example/seed',
      'javascript:alert(1)',
      'not a url',
      '',
      '//backup.example/seed',
      'http://localhost.evil.example/seed',
      'http://127.0.0.1.evil.example/seed',
    ])('rejects %j at construction with a fixed message', (url) => {
      const { fetchImpl } = stubFetch(() => json({ encryptedSeed: SEED }))
      let message = ''
      try {
        createHttpBackupProvider({ url, fetchImpl })
      } catch (error) {
        message = (error as Error).message
      }
      expect(message).not.toBe('')
      if (url) expect(message).not.toContain(url)
    })

    it('uses the same message for every rejected url', () => {
      const messages = new Set<string>()
      for (const url of ['http://a.example/', 'nope', 'ftp://a.example/']) {
        try {
          createHttpBackupProvider({ url })
        } catch (error) {
          messages.add((error as Error).message)
        }
      }
      expect(messages.size).toBe(1)
    })

    it.each([
      'https://backup.example/seed',
      'http://localhost/seed',
      'http://localhost:8787/seed',
      'http://127.0.0.1:8787/seed',
    ])('accepts %s', (url) => {
      const { fetchImpl } = stubFetch(() => json({ encryptedSeed: SEED }))
      expect(() => createHttpBackupProvider({ url, fetchImpl })).not.toThrow()
    })

    it('sets redirect: error on download and upload', async () => {
      const { fetchImpl, calls } = stubFetch(() => json({ encryptedSeed: SEED }))
      const provider = createHttpBackupProvider({ url: URL, fetchImpl })
      await provider.downloadEncryptedKey()
      await provider.uploadEncryptedKey(SEED)
      expect(calls[0]?.init.redirect).toBe('error')
      expect(calls[1]?.init.redirect).toBe('error')
    })

    it('maps a redirect refusal (fetch rejection) to network', async () => {
      const { fetchImpl } = stubFetch(() => {
        throw new TypeError('redirect mode is set to error')
      })
      const provider = createHttpBackupProvider({ url: URL, fetchImpl })
      expect(await codeOf(provider.downloadEncryptedKey())).toBe('network')
    })
  })
})
