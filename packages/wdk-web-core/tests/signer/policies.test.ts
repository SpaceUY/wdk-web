import { describe, expect, it } from 'vitest'
import {
  SignerFailure,
  toFailure,
} from '../../src/signer/reasons.js'
import {
  checkCalls,
} from '../../src/signer/policies.js'
import {
  decodeCall,
  type CallDecoder,
} from '../../src/signer/decoders/index.js'
import type { Call } from '../../src/protocol/index.js'

const TOKEN = `0x${'11'.repeat(20)}`
const OTHER = `0x${'22'.repeat(20)}`
const word = (hex: string): string => hex.replace(/^0x/, '').padStart(64, '0')

const transfer = (to: string, amount: bigint): Call => ({
  to: TOKEN,
  value: '0',
  data: `0xa9059cbb${word(to)}${word(amount.toString(16))}`,
})
const unknownCall = (selector = 'deadbeef'): Call => ({
  to: OTHER,
  value: '0',
  data: `0x${selector}${word('1')}`,
})
const DECODERS = [(c: Call) => decodeCall(c)] as const satisfies readonly CallDecoder[]

describe('checkCalls', () => {
  it('returns every call with its decoding', () => {
    const calls = [transfer(OTHER, 1n), transfer(OTHER, 2n)]
    const result = checkCalls(calls, DECODERS)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.decoded.map((d) => d.call)).toEqual(calls)
    expect(result.decoded.map((d) => d.decoded.kind)).toEqual([
      'erc20.transfer',
      'erc20.transfer',
    ])
  })

  it('refuses a batch with one undecodable call among decodable ones, and names it', () => {
    const result = checkCalls(
      [transfer(OTHER, 1n), unknownCall('cafebabe'), transfer(OTHER, 2n)],
      DECODERS
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toContain('call 2')
    expect(result.reason).toContain(OTHER)
    expect(result.reason).toContain('0xcafebabe')
  })

  it('names the first undecodable call', () => {
    const result = checkCalls(
      [unknownCall(), transfer(OTHER, 1n), unknownCall('cafebabe')],
      DECODERS
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toContain('call 1')
    expect(result.reason).not.toContain('cafebabe')
  })

  it('refuses a call with empty data and does not invent a selector', () => {
    const result = checkCalls([{ to: OTHER, value: '1', data: '0x' }], DECODERS)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toContain('call 1')
    expect(result.reason).toContain('no selector')
  })

  it('refuses everything when there are no decoders', () => {
    expect(checkCalls([transfer(OTHER, 1n)], []).ok).toBe(false)
  })

  it('refuses when a decoder throws', () => {
    const throwing: CallDecoder = () => {
      throw new Error('boom')
    }
    expect(checkCalls([transfer(OTHER, 1n)], [throwing]).ok).toBe(false)
  })

  it('refuses an empty batch', () => {
    expect(checkCalls([], DECODERS).ok).toBe(false)
  })
})

class FakeError extends Error {
  readonly code: string
  constructor(name: string, code: string, message = 'secret-in-message') {
    super(message)
    this.name = name
    this.code = code
  }
}

describe('toFailure', () => {
  it('keeps what a flow raised on purpose', () => {
    expect(
      toFailure(new SignerFailure('denied-by-policy', 'no rule allows it'))
    ).toEqual({
      code: 'denied-by-policy',
      reason: 'no rule allows it',
      kind: 'denied',
    })
    expect(
      toFailure(new SignerFailure('unsupported', 'nope', 'shown text')).text
    ).toBe('shown text')
  })

  it('maps passkey errors by name and code', () => {
    expect(toFailure(new FakeError('PasskeyError', 'cancelled'))).toMatchObject({
      code: 'cancelled',
      kind: 'generic',
    })
    expect(toFailure(new FakeError('PasskeyError', 'no-prf'))).toMatchObject({
      code: 'unsupported',
      kind: 'unsupported',
    })
    expect(toFailure(new FakeError('PasskeyError', 'unknown'))).toMatchObject({
      code: 'failed',
      kind: 'generic',
    })
  })

  it('maps a wrong passkey to wrong-wallet', () => {
    expect(
      toFailure(new FakeError('WrongPasskeyError', 'wrong-passkey'))
    ).toMatchObject({ code: 'wrong-wallet', kind: 'wrong-wallet' })
  })

  it('maps seed download errors', () => {
    expect(
      toFailure(new FakeError('SeedDownloadError', 'unauthorized'))
    ).toMatchObject({ code: 'failed', kind: 'session-expired' })
    expect(
      toFailure(new FakeError('SeedDownloadError', 'not-found'))
    ).toMatchObject({ code: 'failed', kind: 'no-backup' })
    expect(
      toFailure(new FakeError('SeedDownloadError', 'network'))
    ).toMatchObject({ code: 'failed', kind: 'generic' })
  })

  it('maps an unavailable seed', () => {
    expect(
      toFailure(new FakeError('SeedUnavailableError', 'x'))
    ).toMatchObject({ code: 'seed-unavailable', kind: 'no-backup' })
  })

  it('never reads error messages or non-errors', () => {
    for (const thrown of [
      new Error('https://rpc.test/key-abc'),
      new FakeError('Whatever', 'x'),
      'a string',
      { name: 'PasskeyError', code: 'cancelled' },
      null,
      undefined,
    ]) {
      const failure = toFailure(thrown)
      expect(failure.code).toBe('failed')
      expect(JSON.stringify(failure)).not.toMatch(/secret|key-abc/)
    }
  })
})
