import type { Plugin } from 'vite'
import { headersFile, metaCsp, securityHeaders, type HeaderInput } from './security-headers'

// iOS lets a native app use this domain's passkeys only if the domain lists the app in this file (and
// the app lists the domain back as webcredentials:<domain>). The dev server serves it; the build
// writes it to .well-known/ in the output folder.
function appleAppSiteAssociation(appIds: string[]): Plugin {
  const body = JSON.stringify({ webcredentials: { apps: appIds } })
  return {
    name: 'wdk-signer-apple-app-site-association',
    configureServer(server) {
      server.middlewares.use('/.well-known/apple-app-site-association', (_req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.end(body)
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '.well-known/apple-app-site-association', source: body })
    },
  }
}

// Build: a strict Content-Security-Policy in the page, plus `_headers` for the host with the parts a
// <meta> tag can't carry (frame-ancestors). The dev server needs inline styles and a websocket for
// hot reload, so it runs without them; `vite preview` sends the real headers.
function securityHeadersPlugin(input: HeaderInput, hasAasa: boolean): Plugin {
  return {
    name: 'wdk-signer-security-headers',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: metaCsp(input) }, injectTo: 'head-prepend' },
    ],
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '_headers', source: headersFile(input, { appleAppSiteAssociation: hasAasa }) })
    },
    configurePreviewServer(server) {
      const headers = securityHeaders(input)
      server.middlewares.use((_req, res, next) => {
        for (const [name, value] of Object.entries(headers)) res.setHeader(name, value)
        next()
      })
    },
  }
}

/**
 * Vite plugins for the signer app: CSP and security headers on build and preview, and the Apple
 * app-site-association file when `appleAppIds` (Team ID + bundle id, e.g. `ABCDE12345.com.example.app`)
 * is not empty.
 */
export function wdkSignerSecurity(options: HeaderInput & { appleAppIds?: string[] }): Plugin[] {
  const { appleAppIds = [], ...input } = options
  return [...(appleAppIds.length > 0 ? [appleAppSiteAssociation(appleAppIds)] : []), securityHeadersPlugin(input, appleAppIds.length > 0)]
}
