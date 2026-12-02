import { describe, expect, it } from 'vitest'
import { matchLocale } from '../../../src/protocol/index.js'
import {
  counted,
  formatAmount,
  formatUnits,
  isDecimal,
  pluralForm,
  shortHost,
} from '../../../src/signer/ui/format.js'

const MAX_UINT256 = 2n ** 256n - 1n

describe('formatUnits', () => {
  it('formats zero', () => {
    expect(formatUnits(0n, 6)).toBe('0')
  })

  it('formats the smallest unit', () => {
    expect(formatUnits(1n, 6)).toBe('0.000001')
  })

  it('trims trailing zeros of a whole amount', () => {
    expect(formatUnits(1000000n, 6)).toBe('1')
  })

  it('keeps significant fraction digits', () => {
    expect(formatUnits(1234567n, 6)).toBe('1.234567')
    expect(formatUnits(1500000n, 6)).toBe('1.5')
  })

  it('formats max uint256 without float loss', () => {
    expect(formatUnits(MAX_UINT256, 6)).toBe(
      '115792089237316195423570985008687907853269984665640564039457584007913129.639935'
    )
    expect(formatUnits(MAX_UINT256, 0)).toBe(MAX_UINT256.toString())
  })

  it('accepts the largest allowed decimals', () => {
    expect(formatUnits(1n, 36)).toBe(`0.${'0'.repeat(35)}1`)
  })

  it('rejects invalid decimals with a RangeError', () => {
    expect(() => formatUnits(1n, -1)).toThrow(RangeError)
    expect(() => formatUnits(1n, 1.5)).toThrow(RangeError)
    expect(() => formatUnits(1n, 37)).toThrow(RangeError)
    expect(() => formatUnits(1n, Number.NaN)).toThrow(RangeError)
    expect(() => formatUnits(1n, Number.POSITIVE_INFINITY)).toThrow(RangeError)
  })

  it('rejects a negative value with a RangeError', () => {
    expect(() => formatUnits(-1n, 6)).toThrow(RangeError)
  })
})

describe('formatAmount', () => {
  const GROUPED = 1234500000n

  it.each([
    ['es-MX', '1,234.5'],
    ['es-AR', '1.234,5'],
  ])('formats 1234.5 for %s as %s', (tag, expected) => {
    expect(formatAmount(GROUPED, 6, tag)).toBe(expected)
  })

  it('formats zero', () => {
    expect(formatAmount(0n, 6, 'es-MX')).toBe('0')
  })

  it('formats the smallest unit', () => {
    expect(formatAmount(1n, 6, 'en-US')).toBe('0.000001')
    expect(formatAmount(1n, 6, 'es-AR')).toBe('0,000001')
  })

  it('trims trailing zeros of whole values and keeps real fractions', () => {
    expect(formatAmount(1000000n, 6, 'en-US')).toBe('1')
    expect(formatAmount(1500000n, 6, 'pt-BR')).toBe('1,5')
    expect(formatAmount(1234567890000n, 6, 'es-AR')).toBe('1.234.567,89')
  })

  it('groups whole values with the locale separator', () => {
    expect(formatAmount(1234567n, 0, 'en-US')).toBe('1,234,567')
    expect(formatAmount(1234567n, 0, 'es-AR')).toBe('1.234.567')
  })

  it('keeps every digit of 18 decimals', () => {
    expect(formatAmount(1n, 18, 'en-US')).toBe('0.000000000000000001')
    expect(formatAmount(10n ** 18n, 18, 'en-US')).toBe('1')
    expect(formatAmount(1234567890123456789n, 18, 'en-US')).toBe(
      '1.234567890123456789'
    )
  })

  it('keeps every digit of 2^256 - 1', () => {
    expect(formatAmount(MAX_UINT256, 18, 'en-US')).toBe(
      '115,792,089,237,316,195,423,570,985,008,687,907,853,269,984,665,640,564,039,457.584007913129639935'
    )
  })

  it('rejects invalid decimals like formatUnits', () => {
    expect(() => formatAmount(1n, 37, 'en-US')).toThrow(RangeError)
    expect(() => formatAmount(-1n, 6, 'en-US')).toThrow(RangeError)
  })
})

describe('isDecimal', () => {
  it.each(['0', '1234.5'])('accepts %s', (text) => {
    expect(isDecimal(text)).toBe(true)
  })

  it.each(['', '.5', '5.', '-1', '1e21', '1,5', ' 1', '0x1'])(
    'rejects %j',
    (text) => {
      expect(isDecimal(text)).toBe(false)
    }
  )
})

describe('formatAmount with a tag from a host', () => {
  it('formats with grouping when the host sends the posix variant', () => {
    const tag = matchLocale('en-US-posix')?.tag ?? ''
    expect(formatAmount(1234567n, 0, tag)).toBe('1,234,567')
  })

  it('uses ASCII digits even when the host asks for another digit system', () => {
    const tag = matchLocale('es-MX-u-nu-arab')?.tag ?? ''
    expect(formatAmount(1234500000n, 6, tag)).toBe('1,234.5')
  })
})

describe('pluralForm', () => {
  const forms = { one: 'one', other: 'other', many: 'many' }

  it.each([
    ['en', 1n, 'one'],
    ['en', 1000000n, 'other'],
    ['es', 1n, 'one'],
    ['es', 2n, 'other'],
    ['es', 1000000n, 'many'],
    ['es', 1500000n, 'other'],
    ['pt', 0n, 'one'],
    ['pt', 1n, 'one'],
    ['pt', 2n, 'other'],
    ['pt', 1000000n, 'many'],
  ])('%s picks the form for %s', (tag, count, expected) => {
    expect(pluralForm(count, tag, forms)).toBe(expected)
  })

  it('falls back to other when the language has no form for the category', () => {
    expect(pluralForm(1000000n, 'es', { one: 'one', other: 'other' })).toBe(
      'other'
    )
  })

  it('picks the category of counts beyond what Number holds exactly', () => {
    const huge = 10n ** 30n
    expect(pluralForm(MAX_UINT256, 'pt', forms)).toBe('other')
    expect(pluralForm(huge + 1n, 'pt', forms)).toBe('other')
    expect(pluralForm(huge, 'pt', forms)).toBe('many')
    expect(pluralForm(huge, 'es', forms)).toBe('many')
    expect(pluralForm(huge, 'en', forms)).toBe('other')
  })
})

describe('counted', () => {
  it('joins the formatted count and its plural form', () => {
    const forms = { one: 'item', other: 'items' }
    expect(counted(1n, 'en-US', forms)).toBe('1 item')
    expect(counted(1234n, 'en-US', forms)).toBe('1,234 items')
    expect(counted(1234n, 'es-AR', forms)).toBe('1.234 items')
  })
})

describe('shortHost', () => {
  it('returns the host of an origin', () => {
    expect(shortHost('https://app.example.test')).toBe('app.example.test')
  })

  it('keeps a non-default port', () => {
    expect(shortHost('http://localhost:5273')).toBe('localhost:5273')
  })

  it('returns the input when it is not a URL', () => {
    expect(shortHost('not a url')).toBe('not a url')
  })
})
