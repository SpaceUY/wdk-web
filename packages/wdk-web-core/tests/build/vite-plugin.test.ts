import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { preview, type Plugin, type PreviewServer } from 'vite'
import { wdkSignerSecurity } from '../../src/build/vite-plugin'
import { headersFile, metaCsp, securityHeaders } from '../../src/build/security-headers'

const input = {
  hostOrigin: 'https://app.example.com',
  endpoints: ['https://rpc.example.com/v1/KEY', 'https://bundler.example.com/rpc'],
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const hook = (fn: unknown): any => (typeof fn === 'function' ? fn : (fn as { handler: unknown }).handler)

function find(plugins: Plugin[], name: string): Plugin {
  const p = plugins.find((x) => x.name === name)
  if (!p) throw new Error(`plugin ${name} missing`)
  return p
}

function emitted(plugin: Plugin) {
  const files: { fileName: string; source: string }[] = []
  hook(plugin.generateBundle).call({ emitFile: (f: { fileName: string; source: string }) => files.push(f) })
  return files
}

describe('wdkSignerSecurity: security headers plugin', () => {
  const plugin = find(wdkSignerSecurity(input), 'wdk-signer-security-headers')

  it('only applies to the build', () => {
    expect(plugin.apply).toBe('build')
  })

  it('prepends the meta CSP to the head', () => {
    expect(hook(plugin.transformIndexHtml)()).toEqual([
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: metaCsp(input) }, injectTo: 'head-prepend' },
    ])
  })

  it('emits _headers without the apple-app-site-association entry when there are no app ids', () => {
    const files = emitted(plugin)
    expect(files).toEqual([{ type: 'asset', fileName: '_headers', source: headersFile(input, { appleAppSiteAssociation: false }) }])
  })

  it('lists the apple-app-site-association content type in _headers when there are app ids', () => {
    const p = find(wdkSignerSecurity({ ...input, appleAppIds: ['TEAM.com.example.app'] }), 'wdk-signer-security-headers')
    expect(emitted(p)[0]!.source).toContain('/.well-known/apple-app-site-association\n  Content-Type: application/json\n')
  })
})

describe('wdkSignerSecurity: apple-app-site-association plugin', () => {
  it('is absent without app ids', () => {
    expect(wdkSignerSecurity(input).map((p) => p.name)).not.toContain('wdk-signer-apple-app-site-association')
    expect(wdkSignerSecurity({ ...input, appleAppIds: [] }).map((p) => p.name)).not.toContain(
      'wdk-signer-apple-app-site-association',
    )
  })

  const appIds = ['TEAM.com.example.app', 'TEAM.com.example.other']
  const plugin = find(wdkSignerSecurity({ ...input, appleAppIds: appIds }), 'wdk-signer-apple-app-site-association')

  it('emits the file with the webcredentials apps', () => {
    const [file] = emitted(plugin)
    expect(file!.fileName).toBe('.well-known/apple-app-site-association')
    expect(JSON.parse(file!.source)).toEqual({ webcredentials: { apps: appIds } })
  })

  it('serves it from the dev server as JSON', () => {
    let path = ''
    let handler: (req: unknown, res: { setHeader: (k: string, v: string) => void; end: (b: string) => void }) => void = () => {}
    hook(plugin.configureServer)({
      middlewares: { use: (p: string, h: typeof handler) => ((path = p), (handler = h)) },
    })
    const headers: Record<string, string> = {}
    let body = ''
    handler({}, { setHeader: (k, v) => (headers[k] = v), end: (b) => (body = b) })
    expect(path).toBe('/.well-known/apple-app-site-association')
    expect(headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(body)).toEqual({ webcredentials: { apps: appIds } })
  })
})

describe('wdkSignerSecurity: preview', () => {
  it('keeps the preview and dev-server hooks out of any plugin that Vite drops for the serve command', () => {
    // `vite preview` and `vite` both resolve their config with the `serve` command.
    for (const p of wdkSignerSecurity({ ...input, appleAppIds: ['TEAM.com.example.app'] })) {
      if (!p.configurePreviewServer && !p.configureServer) continue
      const apply = p.apply
      expect(apply === undefined || apply === 'serve' || (typeof apply === 'function' && apply({}, { command: 'serve', mode: 'production', isPreview: true }))).toBe(true)
    }
  })
})

describe('wdkSignerSecurity: through vite preview', () => {
  let dir: string
  let server: PreviewServer
  let base: string

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'wdk-preview-'))
    mkdirSync(join(dir, 'dist', '.well-known'), { recursive: true })
    writeFileSync(join(dir, 'dist', 'index.html'), '<!doctype html><html><head></head><body>signer</body></html>')
    // What the build emits for this app id list (the file itself is covered by the generateBundle test).
    writeFileSync(join(dir, 'dist', '.well-known', 'apple-app-site-association'), JSON.stringify({ webcredentials: { apps: ['TEAM.com.example.app'] } }))
    server = await preview({
      root: dir,
      configFile: false,
      logLevel: 'silent',
      plugins: wdkSignerSecurity({ ...input, appleAppIds: ['TEAM.com.example.app'] }),
      build: { outDir: 'dist' },
      preview: { host: '127.0.0.1', port: Number(process.env.SIGNER_PORT ?? 0) },
    })
    const addr = server.httpServer.address()
    if (!addr || typeof addr === 'string') throw new Error('preview server has no address')
    base = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    await server?.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('sends every security header, including frame-ancestors', async () => {
    const res = await fetch(`${base}/`)
    expect(res.status).toBe(200)
    for (const [name, value] of Object.entries(securityHeaders(input))) expect(res.headers.get(name)).toBe(value)
    expect(res.headers.get('Content-Security-Policy')).toMatch(/; frame-ancestors https:\/\/app\.example\.com$/)
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(res.headers.get('Permissions-Policy')).toContain('camera=()')
  })

  it('serves the apple-app-site-association file as JSON', async () => {
    const res = await fetch(`${base}/.well-known/apple-app-site-association`)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/json')
    expect(await res.json()).toEqual({ webcredentials: { apps: ['TEAM.com.example.app'] } })
  })
})

describe('isolation', () => {
  it('nothing in src/build is reachable from the host SDK entry', async () => {
    const { readFileSync, readdirSync } = await import('node:fs')
    const { resolve, dirname } = await import('node:path')
    const seen = new Set<string>()
    const walk = (file: string) => {
      if (seen.has(file)) return
      seen.add(file)
      const src = readFileSync(file, 'utf8')
      for (const m of src.matchAll(/(?:from|import)\s+['"](\.[^'"]*)['"]/g)) {
        const base = resolve(dirname(file), m[1]!.replace(/\.js$/, ''))
        const candidates = [`${base}.ts`, resolve(base, 'index.ts')]
        const next = candidates.find((c) => {
          try { readFileSync(c); return true } catch { return false }
        })
        if (next) walk(next)
      }
    }
    walk(resolve(import.meta.dirname, '../../src/index.ts'))
    expect([...seen].filter((f) => f.includes('/src/build/'))).toEqual([])
    expect(readdirSync(resolve(import.meta.dirname, '../../src/build')).length).toBeGreaterThan(0)
  })
})
