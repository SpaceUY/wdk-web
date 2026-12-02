import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  expect,
  HOST_ORIGIN,
  MESSAGES,
  openHost,
  SIGNER_ORIGIN,
  signerViolations,
  test,
  waitForOutput,
} from '../fixtures'

const m = MESSAGES.en

// Known, and tolerated until the signer is changed: the policy engine's schema library (zod) probes
// for `new Function('')` once, catches the refusal and carries on without code generation. The browser
// still reports the refused probe. It goes away when the signer sets `globalThis.__zod_globalConfig =
// { jitless: true }` before WDK loads; then delete this filter. Anything else, including any other
// eval, is a failure.
const ZOD_JIT_PROBE = /^script-src eval \S+\/assets\/[^/\s]+\.js:\d+:\d+ $/

test.describe('content security policy (built signer, served by preview)', () => {
  test.describe.configure({ timeout: 90_000 })

  test('the response carries the policy, frame-ancestors for the host only, and the other hardening headers', async ({
    request,
  }) => {
    const response = await request.get(`${SIGNER_ORIGIN}/`)
    expect(response.ok()).toBe(true)
    const csp = response.headers()['content-security-policy'] ?? ''
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain(`frame-ancestors ${HOST_ORIGIN}`)
    expect(response.headers()['x-content-type-options']).toBe('nosniff')
    expect(response.headers()['referrer-policy']).toBe('no-referrer')
    // The same policy is in the page itself, for hosts that cannot set headers.
    const html = await response.text()
    expect(html).toContain('<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; script-src &#39;self&#39;')
  })

  test('a full sign flow raises no securitypolicyviolation in the signer', async ({ page, wallet, consoleErrors }) => {
    void wallet
    await openHost(page)
    await page.locator('#sign').click()
    await page.frameLocator('iframe').getByRole('button', { name: m.confirmButton }).click()
    expect((await waitForOutput(page)).state).toBe('ok')
    const violations = await signerViolations(page)
    expect(violations.filter((violation) => !ZOD_JIT_PROBE.test(violation))).toEqual([])
    // The tolerated probe is at most the library's one-time check, not a pattern of evals.
    expect(violations.length).toBeLessThanOrEqual(2)
    expect(consoleErrors).toEqual([])
  })

  test('the policy is enforced: an injected script does not run and is reported', async ({ page, authenticator }) => {
    void authenticator
    await openHost(page)
    const frame = page.frames().find((candidate) => candidate.url().startsWith(SIGNER_ORIGIN))
    if (!frame) throw new Error('the signer frame is not loaded')
    await frame.addScriptTag({ content: 'window.injected = true' }).catch(() => undefined)
    expect(await frame.evaluate(() => (window as unknown as { injected?: boolean }).injected)).toBeUndefined()
    const violations = await signerViolations(page)
    expect(violations.some((violation) => violation.startsWith('script-src'))).toBe(true)
  })

  test('a site other than the host cannot embed the signer', async ({ page }) => {
    // A real second origin on loopback (127.0.0.1, not localhost), serving a page that frames the signer.
    const stranger = createServer((_request, response) => {
      response.setHeader('content-type', 'text/html')
      response.end(`<!doctype html><iframe src="${SIGNER_ORIGIN}/"></iframe>`)
    })
    await new Promise<void>((resolve) => stranger.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = stranger.address() as AddressInfo
      const signerResponse = page.waitForResponse((response) => response.url() === `${SIGNER_ORIGIN}/`)
      await page.goto(`http://127.0.0.1:${port}/`)
      // The signer answers, and says who may embed it; the browser then refuses to show it.
      const response = await signerResponse
      expect(response.headers()['content-security-policy']).toContain(`frame-ancestors ${HOST_ORIGIN}`)
      await expect.poll(() => page.frames().map((frame) => frame.url())).toContain('chrome-error://chromewebdata/')
      expect(page.frames().some((frame) => frame.url().startsWith(SIGNER_ORIGIN))).toBe(false)
    } finally {
      await new Promise((resolve) => stranger.close(resolve))
    }
  })
})
