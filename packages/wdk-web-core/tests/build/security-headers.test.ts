import { describe, expect, it } from 'vitest'
import { connectOrigins, headerCsp, headersFile, metaCsp, securityHeaders } from '../../src/build/security-headers'

const input = {
  hostOrigin: 'https://app.example.com/some/path',
  endpoints: ['https://rpc.example.com/v1/KEY', 'https://bundler.example.com/rpc', 'https://rpc.example.com/other', ''],
}

describe('connectOrigins', () => {
  it('keeps only origins, without paths or API keys, deduplicated', () => {
    expect(connectOrigins(input.endpoints)).toEqual(['https://bundler.example.com', 'https://rpc.example.com'])
  })
})

describe('metaCsp', () => {
  const csp = metaCsp(input)

  it('blocks everything by default and only runs its own scripts', () => {
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|\*/)
  })

  it('only connects to the configured endpoints', () => {
    expect(csp).toContain("connect-src 'self' https://bundler.example.com https://rpc.example.com")
  })

  it('leaves frame-ancestors out (browsers ignore it in a meta tag)', () => {
    expect(csp).not.toContain('frame-ancestors')
  })

  it('works offline with no endpoints', () => {
    expect(metaCsp({ endpoints: [] })).toContain("connect-src 'self';")
  })
})

describe('headerCsp', () => {
  it('lets only the host origin embed the signer', () => {
    expect(headerCsp(input)).toMatch(/; frame-ancestors https:\/\/app\.example\.com$/)
  })
})

describe('headersFile', () => {
  it('lists every security header for all paths', () => {
    const file = headersFile(input, { appleAppSiteAssociation: false })
    expect(file.startsWith('/*\n')).toBe(true)
    for (const [name, value] of Object.entries(securityHeaders(input))) expect(file).toContain(`  ${name}: ${value}\n`)
    expect(file).not.toContain('apple-app-site-association')
  })

  it('serves the apple-app-site-association file as JSON when there is one', () => {
    expect(headersFile(input, { appleAppSiteAssociation: true })).toContain(
      '/.well-known/apple-app-site-association\n  Content-Type: application/json\n',
    )
  })
})
