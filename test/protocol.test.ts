import { describe, expect, it } from 'vitest'
import { isFromOrigin } from '../src/protocol'

const from = (origin: string) => new MessageEvent('message', { origin, data: null })

describe('isFromOrigin', () => {
  const trusted = 'https://signer.example.com'

  it('accepts the exact origin, ignoring a path on the trusted value', () => {
    expect(isFromOrigin(from('https://signer.example.com'), trusted)).toBe(true)
    expect(isFromOrigin(from('https://signer.example.com'), `${trusted}/some/path`)).toBe(true)
  })

  it.each([
    'http://signer.example.com', // scheme
    'https://signer.example.com:8443', // port
    'https://evil.signer.example.com', // subdomain
    'https://signer.example.com.evil.com', // suffix
    'null', // sandboxed or file: frames
    '',
  ])('rejects %j', (origin) => {
    expect(isFromOrigin(from(origin), trusted)).toBe(false)
  })
})
