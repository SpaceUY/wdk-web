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
