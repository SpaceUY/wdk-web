import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DECODERS,
  decodeCall,
  erc20ApproveDecoder,
  erc20TransferDecoder,
  erc4626DepositDecoder,
  erc4626RedeemDecoder,
  erc7540RequestRedeemDecoder,
  type CallDecoder,
  type DecodedCall,
} from '../../src/signer/decoders/index.js'
import type { Call } from '../../src/protocol/index.js'

const TARGET = '0xAbCdEf0123456789aBcDeF0123456789abcdef01'
const ADDR_A = 'a1b2c3d4e5f60718293a4b5c6d7e8f9011223344'
const ADDR_B = 'ffeeddccbbaa99887766554433221100aabbccdd'
const ADDR_C = '00112233445566778899aabbccddeeff00112233'

const word = (hex: string): string => hex.padStart(64, '0')
const addrWord = (address: string): string => word(address)
const uintWord = (value: bigint): string => word(value.toString(16))
const build = (selector: string, words: string[]): Call => ({
  to: TARGET,
  value: '0',
  data: `0x${selector}${words.join('')}`,
})

type Case = {
  name: string
  decoder: CallDecoder
  selector: string
  words: string[]
  expected: DecodedCall
  addressWordIndexes: number[]
}

const target = TARGET.toLowerCase()
const cases: Case[] = [
  {
    name: 'erc20.transfer',
    decoder: erc20TransferDecoder,
    selector: 'a9059cbb',
    words: [addrWord(ADDR_A), uintWord(1_500_000n)],
    expected: {
      kind: 'erc20.transfer',
      target,
      to: `0x${ADDR_A}`,
      amount: 1_500_000n,
    },
    addressWordIndexes: [0],
  },
  {
    name: 'erc20.approve',
    decoder: erc20ApproveDecoder,
    selector: '095ea7b3',
    words: [addrWord(ADDR_A), uintWord(42n)],
    expected: {
      kind: 'erc20.approve',
      target,
      spender: `0x${ADDR_A}`,
      amount: 42n,
    },
    addressWordIndexes: [0],
  },
  {
    name: 'erc4626.deposit',
    decoder: erc4626DepositDecoder,
    selector: '6e553f65',
    words: [uintWord(1000n), addrWord(ADDR_A)],
    expected: {
      kind: 'erc4626.deposit',
      target,
      assets: 1000n,
      receiver: `0x${ADDR_A}`,
    },
    addressWordIndexes: [1],
  },
  {
    name: 'erc4626.redeem',
    decoder: erc4626RedeemDecoder,
    selector: 'ba087652',
    words: [uintWord(7n), addrWord(ADDR_A), addrWord(ADDR_B)],
    expected: {
      kind: 'erc4626.redeem',
      target,
      shares: 7n,
      receiver: `0x${ADDR_A}`,
      owner: `0x${ADDR_B}`,
    },
    addressWordIndexes: [1, 2],
  },
  {
    name: 'erc7540.requestRedeem',
    decoder: erc7540RequestRedeemDecoder,
    selector: '7d41c86e',
    words: [uintWord(9n), addrWord(ADDR_B), addrWord(ADDR_C)],
    expected: {
      kind: 'erc7540.requestRedeem',
      target,
      shares: 9n,
      controller: `0x${ADDR_B}`,
      owner: `0x${ADDR_C}`,
    },
    addressWordIndexes: [1, 2],
  },
]

describe.each(cases)('$name decoder', (c) => {
  it('decodes canonical calldata', () => {
    expect(c.decoder(build(c.selector, c.words))).toEqual(c.expected)
  })

  it('returns null for one extra byte', () => {
    const call = build(c.selector, c.words)
    expect(c.decoder({ ...call, data: `${call.data}00` })).toBeNull()
  })

  it('returns null for a missing word', () => {
    expect(c.decoder(build(c.selector, c.words.slice(0, -1)))).toBeNull()
  })

  it('returns null for an extra word', () => {
    expect(c.decoder(build(c.selector, [...c.words, word('0')]))).toBeNull()
  })

  it('returns null for a dirty address word', () => {
    for (const index of c.addressWordIndexes) {
      const dirty = [...c.words]
      dirty[index] = `01${dirty[index]!.slice(2)}`
      expect(c.decoder(build(c.selector, dirty))).toBeNull()
    }
  })

  it('returns null when only the last nibble of the address padding is dirty', () => {
    for (const index of c.addressWordIndexes) {
      const dirty = [...c.words]
      dirty[index] = `${'0'.repeat(23)}1${dirty[index]!.slice(24)}`
      expect(c.decoder(build(c.selector, dirty))).toBeNull()
    }
  })

  it('returns null for non-hex calldata after the selector', () => {
    const call = build(c.selector, c.words)
    expect(c.decoder({ ...call, data: `${call.data.slice(0, -1)}g` })).toBeNull()
  })

  it('accepts uppercase hex', () => {
    const call = build(c.selector, c.words)
    const upper: Call = {
      to: TARGET.toUpperCase().replace('0X', '0x'),
      value: '0',
      data: `0x${call.data.slice(2).toUpperCase()}`,
    }
    expect(c.decoder(upper)).toEqual(c.expected)
  })

  it('returns null for another selector', () => {
    expect(c.decoder(build('12345678', c.words))).toBeNull()
  })

  it('returns null for data shorter than a selector', () => {
    expect(c.decoder({ to: TARGET, value: '0', data: '0xa9' })).toBeNull()
    expect(c.decoder({ to: TARGET, value: '0', data: '0x' })).toBeNull()
  })

  it('returns lowercase addresses', () => {
    const decoded = c.decoder(build(c.selector, c.words))
    for (const value of Object.values(decoded ?? {})) {
      if (typeof value === 'string' && value.startsWith('0x')) {
        expect(value).toBe(value.toLowerCase())
      }
    }
  })
})

describe('amounts', () => {
  it('decodes amounts up to 2^256-1 exactly', () => {
    const max = 2n ** 256n - 1n
    expect(
      erc20TransferDecoder(build('a9059cbb', [addrWord(ADDR_A), uintWord(max)]))
    ).toEqual({
      kind: 'erc20.transfer',
      target,
      to: `0x${ADDR_A}`,
      amount: max,
    })
    expect(
      erc4626DepositDecoder(
        build('6e553f65', [uintWord(max), addrWord(ADDR_A)])
      )
    ).toEqual({
      kind: 'erc4626.deposit',
      target,
      assets: max,
      receiver: `0x${ADDR_A}`,
    })
  })
})

describe('DEFAULT_DECODERS', () => {
  it('holds the five default decoders', () => {
    expect(DEFAULT_DECODERS).toHaveLength(5)
  })
})

describe('decodeCall', () => {
  it('decodes with the default decoders', () => {
    const call = build('6e553f65', [uintWord(5n), addrWord(ADDR_A)])
    expect(decodeCall(call)).toEqual({
      kind: 'erc4626.deposit',
      target,
      assets: 5n,
      receiver: `0x${ADDR_A}`,
    })
  })

  it('returns null for an unknown selector', () => {
    expect(decodeCall(build('deadbeef', [uintWord(1n)]))).toBeNull()
  })

  it('returns null for short or empty data', () => {
    expect(decodeCall({ to: TARGET, value: '0', data: '0x' })).toBeNull()
    expect(decodeCall({ to: TARGET, value: '0', data: '0xa90559' })).toBeNull()
  })

  it('returns null for malformed known-selector calldata', () => {
    expect(decodeCall(build('a9059cbb', [addrWord(ADDR_A)]))).toBeNull()
  })

  it('uses custom decoders when given, and only those', () => {
    const decoded: DecodedCall = {
      kind: 'erc20.transfer',
      target: 'custom',
      to: '0x1',
      amount: 1n,
    }
    const custom: CallDecoder = () => decoded
    const transfer = build('a9059cbb', [addrWord(ADDR_A), uintWord(1n)])
    expect(decodeCall(transfer, [custom])).toBe(decoded)
    expect(decodeCall(transfer, [])).toBeNull()
  })

  it('takes the first decoder that answers', () => {
    const first: DecodedCall = {
      kind: 'erc20.approve',
      target: 'first',
      spender: '0x1',
      amount: 1n,
    }
    const second: DecodedCall = { ...first, target: 'second' }
    expect(
      decodeCall(build('12345678', []), [
        () => null,
        () => first,
        () => second,
      ])
    ).toBe(first)
  })

  it('treats a throwing decoder as one that does not answer', () => {
    const throwing: CallDecoder = () => {
      throw new Error('boom')
    }
    expect(decodeCall(build('12345678', []), [throwing])).toBeNull()
  })
})
