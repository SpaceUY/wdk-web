// Security headers for the signer. The signer holds the seed in memory while it signs, so no script
// but its own may ever run in it, and only the host site may embed it.
//
// The build puts the policy in a <meta> tag (works on any static host) and also writes `_headers`
// (Netlify / Cloudflare Pages format) with the parts a <meta> tag can't carry, like frame-ancestors.

export type HeaderInput = {
  /** The site allowed to embed the signer. */
  hostOrigin: string
  /** Endpoints the signer calls: RPC, bundler, paymaster. Reduced to their origins. */
  endpoints: string[]
}

const origin = (url: string) => new URL(url).origin

export function connectOrigins(endpoints: string[]): string[] {
  return [...new Set(endpoints.filter((u) => u.trim()).map(origin))].sort()
}

/** For the <meta> tag: everything except frame-ancestors, which browsers ignore there. */
export function metaCsp({ endpoints }: Pick<HeaderInput, 'endpoints'>): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    ['connect-src', "'self'", ...connectOrigins(endpoints)].join(' '),
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

/** The full policy, as an HTTP header. */
export function headerCsp(input: HeaderInput): string {
  return `${metaCsp(input)}; frame-ancestors ${origin(input.hostOrigin)}`
}

export function securityHeaders(input: HeaderInput): Record<string, string> {
  return {
    'Content-Security-Policy': headerCsp(input),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    // No Cross-Origin-Opener-Policy: the creation popup needs window.opener to answer the host.
  }
}

/** `_headers` file for Netlify / Cloudflare Pages. Other hosts: copy the same headers. */
export function headersFile(input: HeaderInput, opts: { appleAppSiteAssociation: boolean }): string {
  const lines = ['/*', ...Object.entries(securityHeaders(input)).map(([k, v]) => `  ${k}: ${v}`)]
  if (opts.appleAppSiteAssociation) {
    lines.push('', '/.well-known/apple-app-site-association', '  Content-Type: application/json')
  }
  return lines.join('\n') + '\n'
}
