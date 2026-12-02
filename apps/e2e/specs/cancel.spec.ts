import {
  expect,
  hostMessages,
  holdPasskey,
  MESSAGES,
  openHost,
  openPrompts,
  releasePasskey,
  test,
  waitForOutput,
} from '../fixtures'

const m = MESSAGES.en

// The passkey prompt is held open (see holdPasskey) while the host closes the dialog, and let go
// afterwards: the late answer must not show, sign, send or reveal anything.
test.describe('the host closes the dialog during a passkey prompt', () => {
  test.describe.configure({ timeout: 90_000 })

  for (const action of ['sign', 'send', 'reveal'] as const) {
    test(`${action}: when the prompt finally answers, nothing is shown, signed, sent or revealed`, async ({
      page,
      wallet,
      network,
    }) => {
      void wallet
      await openHost(page)
      const frame = page.frameLocator('iframe')
      if (action === 'send') {
        await page.locator('#token').fill('0x1111111111111111111111111111111111111111')
        await page.locator('#to').fill('0x2222222222222222222222222222222222222222')
        await page.locator('#amount').fill('1000000')
      }
      await holdPasskey(page)
      await page.locator(`#${action}`).click()
      await frame.getByRole('button', { name: action === 'reveal' ? m.revealButton : m.confirmButton }).click()
      // The signer is working on the passkey, and the prompt is open.
      await expect(frame.getByRole('heading', { name: m.working[action === 'sign' ? 'sign' : 'open'].title })).toBeVisible()
      await expect.poll(() => openPrompts(page)).toBe(1)

      // The host closes the dialog while the prompt is open.
      await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.close())
      const output = await waitForOutput(page)
      expect(output.state).toBe('error')
      // A send that was posted but not yet reported sent may still have gone out, so the SDK
      // says so (T-020); signing and reveal stay a plain rejection.
      expect(output.text).toMatch(action === 'send' ? /^failed: .*may have been sent/ : /^rejected:/)
      await expect(frame.locator('#view')).toBeEmpty()

      // The prompt answers late.
      await releasePasskey(page)

      await expect(frame.locator('#view')).toBeEmpty()
      await expect(frame.locator('.wdkw-word')).toHaveCount(0)
      const types = (await hostMessages(page)).map((message) => (message as { type?: string }).type)
      expect(types).not.toContain('message-signed')
      expect(types).not.toContain('execute-sent')
      expect(types).not.toContain('revealed')
      expect(network.bundler).toEqual([])
      expect(network.paymaster).toEqual([])
    })
  }

  test('the hold is real: without the cancel, the held prompt keeps the request pending until released', async ({
    page,
    wallet,
  }) => {
    void wallet
    await openHost(page)
    await holdPasskey(page)
    await page.locator('#sign').click()
    const frame = page.frameLocator('iframe')
    await frame.getByRole('button', { name: m.confirmButton }).click()
    await expect.poll(() => openPrompts(page)).toBe(1)
    await page.waitForTimeout(1500)
    await expect(page.locator('#output')).toHaveAttribute('data-state', 'pending')
    await releasePasskey(page)
    expect((await waitForOutput(page)).state).toBe('ok')
  })
})
