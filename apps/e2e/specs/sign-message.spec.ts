import { verifyPersonalMessage } from '../../../packages/wdk-web-core/src/signer/wallet/wdk-account'
import {
  expect,
  hostMessages,
  MESSAGES,
  openHost,
  signerFrame,
  test,
  VECTOR,
  waitForOutput,
} from '../fixtures'

const m = MESSAGES.en

test.describe('sign message', () => {
  test.describe.configure({ timeout: 90_000 })

  test('shows the message, then signs with the owner key', async ({ page, wallet, consoleErrors }) => {
    await openHost(page)
    await page.locator('#message').fill('Sign in to the example site')
    await page.locator('#sign').click()

    const frame = page.frameLocator('iframe')
    await expect(frame.getByRole('heading', { name: m.signTitle })).toBeVisible()
    await expect(frame.locator('.wdkw-value', { hasText: 'Sign in to the example site' })).toBeVisible()
    await expect(frame.locator('.wdkw-value', { hasText: wallet.safeAddress.toLowerCase() })).toBeVisible()
    await frame.getByRole('button', { name: m.confirmButton }).click()

    const output = await waitForOutput(page)
    expect(output.state, output.text).toBe('ok')
    const signed = JSON.parse(output.text) as { signature: string; ownerAddress: string; safeAddress: string }
    expect(signed.safeAddress).toBe(VECTOR.safeAddress.toLowerCase())
    expect(signed.ownerAddress).toBe(VECTOR.ownerAddress)
    // Recovered from the signature itself, not compared with a hardcoded value.
    expect(
      await verifyPersonalMessage({
        address: signed.ownerAddress,
        message: 'Sign in to the example site',
        signature: signed.signature,
      })
    ).toBe(true)

    // The seed and the phrase never cross to the host: only the signature and addresses do.
    const messages = await hostMessages(page)
    expect(JSON.stringify(messages)).not.toContain(VECTOR.mnemonic.split(' ').slice(0, 3).join(' '))
    expect(messages.map((message) => (message as { type?: string }).type)).toContain('message-signed')
    expect(consoleErrors).toEqual([])
  })

  test('cancel on the confirm screen ends as rejected and signs nothing', async ({ page, wallet }) => {
    void wallet
    await openHost(page)
    await page.locator('#sign').click()
    const frame = page.frameLocator('iframe')
    await frame.getByRole('button', { name: m.cancel }).click()

    const output = await waitForOutput(page)
    expect(output.state).toBe('error')
    expect(output.text).toMatch(/^rejected:/)
    const types = (await hostMessages(page)).map((message) => (message as { type?: string }).type)
    expect(types).not.toContain('message-signed')
  })

  test('a wallet whose address differs from the seed ends as wrong-wallet and signs nothing', async ({
    page,
    wallet,
    hostWallet,
  }) => {
    void wallet
    // The host remembers another wallet's address next to this wallet's seed.
    await hostWallet({ safeAddress: `0x${'5'.repeat(40)}` })
    await openHost(page)
    await page.locator('#sign').click()
    await page.frameLocator('iframe').getByRole('button', { name: m.confirmButton }).click()

    const output = await waitForOutput(page)
    expect(output.state).toBe('error')
    expect(output.text).toMatch(/^wrong-wallet:/)
    const types = (await hostMessages(page)).map((message) => (message as { type?: string }).type)
    expect(types).not.toContain('message-signed')
  })

  test('a message of exactly 32 bytes is refused before any screen is shown', async ({ page, wallet }) => {
    void wallet
    await openHost(page)
    await page.locator('#message').fill('a'.repeat(32))
    await page.locator('#sign').click()

    const output = await waitForOutput(page)
    expect(output.state).toBe('error')
    expect(output.text).toMatch(/^invalid-request:/)
    await expect(page.frameLocator('iframe').getByRole('heading', { name: m.signTitle })).toHaveCount(0)
    expect(signerFrame(page).url()).toContain('/')
  })
})
