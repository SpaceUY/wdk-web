import { describe, expect, it } from 'vitest'
import { LOCALES } from '../../../src/protocol/index.js'
import { MESSAGES } from '../../../src/signer/ui/messages.js'

// Lists every path to a text; functions are called with fixed samples.
function flatten(value: unknown, path: string, out: Map<string, string>): void {
  if (typeof value === 'string') {
    out.set(path, value)
    return
  }
  if (typeof value === 'function') {
    const fn = value as (...args: unknown[]) => unknown
    // One sample per signature: (money), (spender, money), (spender, count,
    // tag) and (count, tag).
    const args: unknown[] =
      fn.length === 3
        ? ['S', 7n, 'en-US']
        : path.endsWith('allowAsset')
          ? ['S', '1 TKN']
          : fn.length === 1
            ? ['1 TKN']
            : [7n, 'en-US']
    const text = fn(...args)
    if (typeof text !== 'string') throw new Error(`${path} must return text`)
    out.set(`${path}()`, text)
    return
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      flatten(child, path === '' ? key : `${path}.${key}`, out)
    }
    return
  }
  throw new Error(`${path} is not a text`)
}

const flat = (locale: (typeof LOCALES)[number]): Map<string, string> => {
  const out = new Map<string, string>()
  flatten(MESSAGES[locale], '', out)
  return out
}

describe('generic UI catalogs', () => {
  it('has one catalog per supported language', () => {
    expect(Object.keys(MESSAGES).sort()).toEqual([...LOCALES].sort())
  })

  it.each(LOCALES)('%s has exactly the keys of the English catalog', (code) => {
    expect([...flat(code).keys()].sort()).toEqual([...flat('en').keys()].sort())
  })

  it.each(LOCALES)('%s has only non-empty texts', (code) => {
    for (const [path, text] of flat(code)) {
      expect(text.trim().length, `${code}.${path}`).toBeGreaterThan(0)
    }
  })

  it('has a text for every screen of the recovery phrase flow', () => {
    for (const code of LOCALES) {
      const m = MESSAGES[code]
      for (const key of [
        'revealTitle',
        'revealWarning',
        'revealButton',
        'phraseTitle',
        'phraseWarning',
        'doneButton',
      ] as const) {
        expect(m[key].trim().length, `${code}.${key}`).toBeGreaterThan(0)
      }
      expect(m.working.sign.title.length).toBeGreaterThan(0)
      expect(m.working.send.title.length).toBeGreaterThan(0)
      expect(m.results.signed.length).toBeGreaterThan(0)
    }
  })

  it.each(['es', 'pt'] as const)(
    '%s does not copy the English text of a title or a button',
    (code) => {
      for (const key of [
        'confirmTitle',
        'confirmButton',
        'createTitle',
        'createButton',
        'errorTitle',
        'revealTitle',
        'phraseTitle',
        'doneButton',
        'signTitle',
      ] as const) {
        expect(MESSAGES[code][key], key).not.toBe(MESSAGES.en[key])
      }
    }
  )

  it.each(LOCALES)('%s interpolates the values it is given', (code) => {
    const m = MESSAGES[code]
    expect(m.describe.sendAsset('1.5 TKN')).toContain('1.5 TKN')
    expect(m.describe.sendOther(123n, 'en-US')).toContain('123')
    expect(m.describe.allowAsset('0xabcd', '1.5 TKN')).toContain('1.5 TKN')
    expect(m.describe.allowAsset('0xabcd', '1.5 TKN')).toContain('0xabcd')
    expect(m.describe.allowOther('0xabcd', 123n, 'en-US')).toContain('123')
    expect(m.describe.deposit(123n, 'en-US')).toContain('123')
    expect(m.describe.redeem(77n, 'en-US')).toContain('77')
    expect(m.describe.requestRedeem(88n, 'en-US')).toContain('88')
    expect(m.rawUnits(42n, 'en-US')).toContain('42')
    expect(m.phraseExpires(3n, 'en-US')).toContain('3')
  })

  it.each(LOCALES)('%s keeps passkey and Safe untranslated', (code) => {
    const m = MESSAGES[code]
    expect(m.safe).toBe('Safe')
    expect(m.createButton.toLowerCase()).toContain('passkey')
    expect(m.confirmButton.toLowerCase()).toContain('passkey')
  })
})

describe('the phrase expiry sentence', () => {
  it.each([
    ['en', 'en-US', 1n, 'This screen closes in 1 minute'],
    ['en', 'en-US', 3n, 'This screen closes in 3 minutes'],
    ['es', 'es-MX', 1n, 'Esta pantalla se cierra en 1 minuto'],
    ['es', 'es-MX', 3n, 'Esta pantalla se cierra en 3 minutos'],
    ['pt', 'pt-BR', 1n, 'Esta tela fecha em 1 minuto'],
    ['pt', 'pt-BR', 3n, 'Esta tela fecha em 3 minutos'],
  ] as const)('%s says %s for %s', (code, tag, minutes, sentence) => {
    expect(MESSAGES[code].phraseExpires(minutes, tag)).toBe(sentence)
  })
})

// One singular and one plural sentence per counted text. The category comes
// from Intl.PluralRules: `pt` selects `one` for 0 and `es`/`pt` select `many`
// for whole millions.
type Counted = {
  rawUnits: [one: string, two: string]
  sendOther: [one: string, two: string]
  allowOther: [one: string, two: string]
  redeem: [one: string, two: string]
  requestRedeem: [one: string, two: string]
  million: { rawUnits: string; redeem: string }
}

const COUNTED: Record<(typeof LOCALES)[number], { tag: string } & Counted> = {
  en: {
    tag: 'en-US',
    rawUnits: ['1 raw unit', '2 raw units'],
    sendOther: [
      'Send 1 raw unit of another token',
      'Send 2 raw units of another token',
    ],
    allowOther: [
      'Allow S to use 1 raw unit of another token',
      'Allow S to use 2 raw units of another token',
    ],
    redeem: ['Withdraw 1 vault share', 'Withdraw 2 vault shares'],
    requestRedeem: [
      'Request withdrawal of 1 vault share',
      'Request withdrawal of 2 vault shares',
    ],
    million: {
      rawUnits: '1,000,000 raw units',
      redeem: 'Withdraw 1,000,000 vault shares',
    },
  },
  es: {
    tag: 'es-MX',
    rawUnits: ['1 unidad base', '2 unidades base'],
    sendOther: [
      'Enviar 1 unidad base de otro token',
      'Enviar 2 unidades base de otro token',
    ],
    allowOther: [
      'Permitir que S use 1 unidad base de otro token',
      'Permitir que S use 2 unidades base de otro token',
    ],
    redeem: [
      'Retirar 1 participación de la bóveda',
      'Retirar 2 participaciones de la bóveda',
    ],
    requestRedeem: [
      'Solicitar el retiro de 1 participación de la bóveda',
      'Solicitar el retiro de 2 participaciones de la bóveda',
    ],
    million: {
      rawUnits: '1,000,000 de unidades base',
      redeem: 'Retirar 1,000,000 de participaciones de la bóveda',
    },
  },
  pt: {
    tag: 'pt-BR',
    rawUnits: ['1 unidade base', '2 unidades base'],
    sendOther: [
      'Enviar 1 unidade base de outro token',
      'Enviar 2 unidades base de outro token',
    ],
    allowOther: [
      'Permitir que S use 1 unidade base de outro token',
      'Permitir que S use 2 unidades base de outro token',
    ],
    redeem: ['Resgatar 1 cota do cofre', 'Resgatar 2 cotas do cofre'],
    requestRedeem: [
      'Solicitar o resgate de 1 cota do cofre',
      'Solicitar o resgate de 2 cotas do cofre',
    ],
    million: {
      rawUnits: '1.000.000 de unidades base',
      redeem: 'Resgatar 1.000.000 de cotas do cofre',
    },
  },
}

describe.each(LOCALES)('plural sentences in %s', (code) => {
  const m = MESSAGES[code]
  const expected = COUNTED[code]
  const counts = [1n, 2n] as const
  const forEachCount = (
    call: (count: bigint) => string,
    sentences: [string, string]
  ): void => {
    expect(counts.map((count) => call(count))).toEqual(sentences)
  }

  it('counts raw units', () => {
    forEachCount((n) => m.rawUnits(n, expected.tag), expected.rawUnits)
  })

  it('counts the units of another token sent', () => {
    forEachCount(
      (n) => m.describe.sendOther(n, expected.tag),
      expected.sendOther
    )
  })

  it('counts the units of another token allowed', () => {
    forEachCount(
      (n) => m.describe.allowOther('S', n, expected.tag),
      expected.allowOther
    )
  })

  it('counts the shares of a withdrawal', () => {
    forEachCount((n) => m.describe.redeem(n, expected.tag), expected.redeem)
  })

  it('counts the shares of a withdrawal request', () => {
    forEachCount(
      (n) => m.describe.requestRedeem(n, expected.tag),
      expected.requestRedeem
    )
  })

  it('words a whole million as the language requires', () => {
    expect(m.rawUnits(1000000n, expected.tag)).toBe(expected.million.rawUnits)
    expect(m.describe.redeem(1000000n, expected.tag)).toBe(
      expected.million.redeem
    )
  })
})

describe('plural sentences for zero', () => {
  it('uses the singular in pt', () => {
    expect(MESSAGES.pt.rawUnits(0n, 'pt-BR')).toBe('0 unidade base')
  })
})

describe('plural sentences follow the tag, not the catalog', () => {
  it('groups the digits with the separator of the tag', () => {
    expect(MESSAGES.es.rawUnits(1234n, 'es-AR')).toBe('1.234 unidades base')
    expect(MESSAGES.es.rawUnits(1234n, 'es-MX')).toBe('1,234 unidades base')
    expect(MESSAGES.pt.describe.redeem(1234n, 'pt-BR')).toBe(
      'Resgatar 1.234 cotas do cofre'
    )
  })

  it('keeps every digit of the largest count', () => {
    const max = 2n ** 256n - 1n
    expect(MESSAGES.en.rawUnits(max, 'en-US')).toBe(
      '115,792,089,237,316,195,423,570,985,008,687,907,853,269,984,665,640,564,039,457,584,007,913,129,639,935 raw units'
    )
    expect(MESSAGES.pt.rawUnits(max, 'pt-BR')).toBe(
      '115.792.089.237.316.195.423.570.985.008.687.907.853.269.984.665.640.564.039.457.584.007.913.129.639.935 unidades base'
    )
  })
})
