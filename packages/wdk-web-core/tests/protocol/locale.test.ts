import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LOCALE,
  DEFAULT_RESOLVED_LOCALE,
  LOCALES,
  matchLocale,
  parseHostToSigner,
  parseHostToSignerWithId,
  parseLocale,
} from '../../src/protocol/index.js'

const ADDRESS = '0x1111111111111111111111111111111111111111'

const validExecute = () => ({
  v: 1,
  type: 'execute-request',
  id: 'req-1',
  calls: [{ to: ADDRESS, value: '0', data: '0xa9059cbb' }],
  expectedAddress: ADDRESS,
  accessToken: 'token',
})

const validCreate = () => ({
  v: 1,
  type: 'create-context',
  label: 'My wallet',
  challenge: { message: 'sign this', nonce: 'n-1' },
})

describe('locales', () => {
  it('lists the three languages and defaults to English with the US tag', () => {
    expect([...LOCALES].sort()).toEqual(['en', 'es', 'pt'])
    expect(DEFAULT_LOCALE).toBe('en')
    expect(DEFAULT_RESOLVED_LOCALE).toEqual({ language: 'en', tag: 'en-US' })
  })
})

// A valid BCP 47 tag exactly one character past the limit, so only its length
// can make it fail.
const JUST_OVER = 'es-419-valencia-u-nu-latn-ca-gregory'
const LONGEST = 'es-419-u-ca-gregory-co-trad-nu-latn'

describe('matchLocale', () => {
  it.each([
    ['es', { language: 'es', tag: 'es' }],
    ['PT-br', { language: 'pt', tag: 'pt-BR' }],
    ['es-419', { language: 'es', tag: 'es-419' }],
  ])('accepts %s', (value, expected) => {
    expect(matchLocale(value)).toEqual(expected)
  })

  it.each(['fr', 'es_MX', '', ['en'], undefined, null, 5])(
    'returns null for %j',
    (value) => {
      expect(matchLocale(value)).toBeNull()
    }
  )

  it('drops the posix variant', () => {
    expect(matchLocale('en-US-posix')).toEqual({ language: 'en', tag: 'en-US' })
  })

  it.each([
    ['es-MX-u-nu-arab', { language: 'es', tag: 'es-MX' }],
    ['en-US-x-foo', { language: 'en', tag: 'en-US' }],
    ['en-US-t-es', { language: 'en', tag: 'en-US' }],
  ])('keeps only the base tag of %s', (value, expected) => {
    expect(matchLocale(value)).toEqual(expected)
  })

  it('keeps language, script and region', () => {
    expect(matchLocale('es-Latn-MX-u-nu-arab')).toEqual({
      language: 'es',
      tag: 'es-Latn-MX',
    })
  })

  it('rejects a valid 36 character tag and accepts the 35 character one', () => {
    expect(JUST_OVER).toHaveLength(36)
    expect(Intl.getCanonicalLocales(JUST_OVER)).toHaveLength(1)
    expect(matchLocale(JUST_OVER)).toBeNull()
    expect(LONGEST).toHaveLength(35)
    expect(matchLocale(LONGEST)).toEqual({ language: 'es', tag: 'es-419' })
  })
})

describe('parseLocale', () => {
  it('resolves a supported tag', () => {
    expect(parseLocale('pt-BR')).toEqual({ language: 'pt', tag: 'pt-BR' })
  })

  it.each(['fr', 'garbage!!', '', ['en'], undefined, null, 5])(
    'falls back to the en default for %j',
    (value) => {
      expect(parseLocale(value)).toEqual({ language: 'en', tag: 'en-US' })
      expect(parseLocale(value)).toEqual(DEFAULT_RESOLVED_LOCALE)
    }
  )
})

describe('locale in host messages', () => {
  it.each(['es', 'pt-BR'])(
    'keeps a valid %s on execute-request and create-context',
    (locale) => {
      const execute = { ...validExecute(), locale }
      const create = { ...validCreate(), locale }
      expect(parseHostToSigner(execute)).toEqual(execute)
      expect(parseHostToSigner(create)).toEqual(create)
    }
  )

  it('keeps a valid locale on sign-message-request and reveal-request', () => {
    const sign = {
      v: 1,
      type: 'sign-message-request',
      id: 'r1',
      message: 'hi',
      expectedAddress: ADDRESS,
      locale: 'pt-BR',
    }
    const reveal = {
      v: 1,
      type: 'reveal-request',
      id: 'r2',
      expectedAddress: ADDRESS,
      locale: 'es',
    }
    expect(parseHostToSigner(sign)).toEqual(sign)
    expect(parseHostToSigner(reveal)).toEqual(reveal)
  })

  it('leaves the field out when the host sends none', () => {
    expect(parseHostToSigner(validExecute())).not.toHaveProperty('locale')
    expect(parseHostToSigner(validCreate())).not.toHaveProperty('locale')
  })

  it.each(['fr', 5, ['en']])(
    'drops an invalid locale %j and still returns the message',
    (locale) => {
      expect(parseHostToSigner({ ...validExecute(), locale })).toEqual(
        validExecute()
      )
      expect(parseHostToSigner({ ...validCreate(), locale })).toEqual(
        validCreate()
      )
      const withId = parseHostToSignerWithId({ ...validExecute(), locale })
      expect(withId).toEqual({ ok: validExecute() })
    }
  )

  it('stores the base tag without extensions', () => {
    expect(
      parseHostToSigner({ ...validExecute(), locale: 'es-MX-u-nu-arab' })
    ).toEqual({ ...validExecute(), locale: 'es-MX' })
    expect(
      parseHostToSigner({ ...validCreate(), locale: 'en-US-x-foo' })
    ).toEqual({ ...validCreate(), locale: 'en-US' })
  })

  it('does not rescue an otherwise invalid message', () => {
    expect(
      parseHostToSigner({ ...validExecute(), locale: 'en', calls: [] })
    ).toBeNull()
  })
})
