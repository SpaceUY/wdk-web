import { describe, expect, it } from 'vitest'
import { formatUnits, isAddress, parseUnits } from '../signer/token'

describe('parseUnits', () => {
  it.each([
    ['1', 6, 1_000_000n],
    ['1.5', 6, 1_500_000n],
    ['0.000001', 6, 1n],
    [' 42 ', 0, 42n],
    ['10.25', 18, 10_250_000_000_000_000_000n],
  ])('%j with %i decimals', (value, decimals, expected) => {
    expect(parseUnits(value, decimals)).toBe(expected)
  })

  it.each(['', '-1', '1e3', '1.', '.5', 'abc', '1,5'])('rejects %j', (value) => {
    expect(() => parseUnits(value, 6)).toThrow('Enter an amount like 1.5')
  })

  it('rejects more decimals than the token has', () => {
    expect(() => parseUnits('0.0000001', 6)).toThrow('Use at most 6 decimals')
  })
})

describe('formatUnits', () => {
  it.each([
    [1_500_000n, 6, '1.5'],
    [1_000_000n, 6, '1'],
    [1n, 6, '0.000001'],
    [0n, 6, '0'],
  ])('%s with %i decimals', (value, decimals, expected) => {
    expect(formatUnits(value, decimals)).toBe(expected)
  })

  it('round-trips with parseUnits', () => {
    expect(formatUnits(parseUnits('123.456789', 6), 6)).toBe('123.456789')
  })
})

describe('isAddress', () => {
  it('accepts a 20-byte hex address', () => {
    expect(isAddress('0x0000000071727De22E5E9d8BAf0edAc6f37da032')).toBe(true)
  })

  it.each(['', '0x', '0x123', '0000000071727De22E5E9d8BAf0edAc6f37da032', '0xZZ00000071727De22E5E9d8BAf0edAc6f37da032'])(
    'rejects %j',
    (value) => {
      expect(isAddress(value)).toBe(false)
    },
  )
})
