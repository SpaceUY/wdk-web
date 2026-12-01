import { describe, expect, it } from 'vitest'
import { isFromOrigin } from '../../src/protocol/index.js'

const TRUSTED = 'https://signer.example.test'

const eventFrom = (origin: string): MessageEvent =>
  ({ origin }) as unknown as MessageEvent

describe('isFromOrigin', () => {
  it('accepts the exact origin', () => {
    expect(isFromOrigin(eventFrom(TRUSTED), TRUSTED)).toBe(true)
  })

  it('accepts a trusted origin written with a path', () => {
    expect(isFromOrigin(eventFrom(TRUSTED), `${TRUSTED}/some/path`)).toBe(true)
  })

  it('rejects another port', () => {
    expect(
      isFromOrigin(eventFrom('https://signer.example.test:8443'), TRUSTED)
    ).toBe(false)
  })

  it('rejects another scheme', () => {
    expect(isFromOrigin(eventFrom('http://signer.example.test'), TRUSTED)).toBe(
      false
    )
  })

  it('rejects a subdomain', () => {
    expect(
      isFromOrigin(eventFrom('https://evil.signer.example.test'), TRUSTED)
    ).toBe(false)
    expect(isFromOrigin(eventFrom('https://example.test'), TRUSTED)).toBe(false)
  })

  it('rejects a suffix lookalike', () => {
    expect(
      isFromOrigin(eventFrom('https://signer.example.test.evil.test'), TRUSTED)
    ).toBe(false)
    expect(
      isFromOrigin(eventFrom('https://notsigner.example.test'), TRUSTED)
    ).toBe(false)
  })

  it('rejects the null origin and the empty origin', () => {
    expect(isFromOrigin(eventFrom('null'), TRUSTED)).toBe(false)
    expect(isFromOrigin(eventFrom('null'), 'null')).toBe(false)
    expect(isFromOrigin(eventFrom(''), TRUSTED)).toBe(false)
  })

  it('rejects an unparsable or empty trusted origin', () => {
    expect(isFromOrigin(eventFrom(TRUSTED), 'not a url')).toBe(false)
    expect(isFromOrigin(eventFrom(''), '')).toBe(false)
    expect(isFromOrigin(eventFrom(TRUSTED), '')).toBe(false)
  })
})

describe('isFromOrigin: lookalikes', () => {
  it('matches an IPv6 origin exactly', () => {
    const trusted = 'https://[::1]:8443'
    expect(isFromOrigin(eventFrom('https://[::1]:8443'), trusted)).toBe(true)
    expect(isFromOrigin(eventFrom('https://[::2]:8443'), trusted)).toBe(false)
    expect(isFromOrigin(eventFrom('https://[::1]:9443'), trusted)).toBe(false)
    expect(isFromOrigin(eventFrom('https://[::1]'), trusted)).toBe(false)
    expect(isFromOrigin(eventFrom('http://[::1]:8443'), trusted)).toBe(false)
    expect(isFromOrigin(eventFrom('https://[::ffff:7f00:1]:8443'), trusted)).toBe(false)
    // The trusted value is normalised; the event origin is compared as sent.
    expect(isFromOrigin(eventFrom('https://[::1]:8443'), 'https://[0:0:0:0:0:0:0:1]:8443')).toBe(true)
    expect(isFromOrigin(eventFrom('https://[0:0:0:0:0:0:0:1]:8443'), trusted)).toBe(false)
    expect(isFromOrigin(eventFrom('https://127.0.0.1:8443'), trusted)).toBe(false)
  })

  it('does not take an IPv6 literal for a hostname', () => {
    expect(isFromOrigin(eventFrom('https://::1:8443'), 'https://[::1]:8443')).toBe(false)
    expect(isFromOrigin(eventFrom('https://[::1]:8443'), 'https://::1:8443')).toBe(false)
  })

  it('refuses punycode and unicode lookalikes of the trusted host', () => {
    // Cyrillic small letter byelorussian-ukrainian i (U+0456) in place of "i".
    const lookalike = 'https://sіgner.example.test'
    const punycode = new URL(lookalike).origin
    expect(punycode).toMatch(/^https:\/\/xn--/)
    expect(isFromOrigin(eventFrom(punycode), TRUSTED)).toBe(false)
    expect(isFromOrigin(eventFrom(lookalike), TRUSTED)).toBe(false)
    expect(isFromOrigin(eventFrom('https://xn--signer.example.test'), TRUSTED)).toBe(false)
    expect(isFromOrigin(eventFrom('https://signer.example.test.'), TRUSTED)).toBe(false)
  })

  it('compares an internationalised trusted origin through its punycode form', () => {
    const trusted = 'https://bücher.example.test'
    const ascii = new URL(trusted).origin
    expect(ascii).toBe('https://xn--bcher-kva.example.test')
    expect(isFromOrigin(eventFrom(ascii), trusted)).toBe(true)
    expect(isFromOrigin(eventFrom(ascii), ascii)).toBe(true)
    expect(isFromOrigin(eventFrom('https://bucher.example.test'), trusted)).toBe(false)
    expect(isFromOrigin(eventFrom(TRUSTED), trusted)).toBe(false)
  })

  it('refuses a trusted origin with userinfo pointing somewhere else', () => {
    expect(isFromOrigin(eventFrom('https://evil.test'), 'https://evil.test@signer.example.test')).toBe(
      false
    )
  })
})

describe('isFromOrigin: opaque trusted origins', () => {
  const opaque = [
    'file:///tmp/signer.html',
    'file://',
    'data:text/html,hello',
    'about:blank',
    'javascript:alert(1)',
    'blob:null/00000000-0000-0000-0000-000000000000',
    'null',
  ]
  const events = ['null', '', 'file://', 'file:///tmp/signer.html', 'data:', 'about:blank', TRUSTED]

  it.each(opaque)('refuses every event when the trusted origin is %j', (trusted) => {
    for (const origin of events) {
      expect(isFromOrigin(eventFrom(origin), trusted)).toBe(false)
    }
  })

  it('has opaque fixtures that really resolve to the null origin or fail to parse', () => {
    for (const trusted of opaque) {
      let origin = 'unparsable'
      try {
        origin = new URL(trusted).origin
      } catch {
        // stays unparsable
      }
      expect(['null', 'unparsable']).toContain(origin)
    }
  })
})
