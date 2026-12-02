import {
  ASSET,
  expect,
  hostMessages,
  MESSAGES,
  openHost,
  RECIPIENT,
  test,
  VECTOR,
  waitForOutput,
} from '../fixtures'

const m = MESSAGES.en

async function fillTransfer(
  page: import('@playwright/test').Page,
  input: { token?: string; to?: string; amount?: string } = {}
): Promise<void> {
  await page.locator('#token').fill(input.token ?? ASSET.address)
  await page.locator('#to').fill(input.to ?? RECIPIENT)
  await page.locator('#amount').fill(input.amount ?? '1500000')
}

test.describe('execute', () => {
  test.describe.configure({ timeout: 90_000 })

  test('sponsored send: the confirm screen names the asset, the bundler gets one operation from the Safe', async ({
    page,
    wallet,
    network,
    consoleErrors,
  }) => {
    void wallet
    await openHost(page)
    await fillTransfer(page)
    await page.locator('#send').click()

    const frame = page.frameLocator('iframe')
    await expect(frame.getByRole('heading', { name: m.confirmTitle })).toBeVisible()
    await expect(frame.getByText(`Send 1.5 ${ASSET.symbol}`)).toBeVisible()
    await expect(frame.locator('.wdkw-value', { hasText: RECIPIENT })).toBeVisible()
    await frame.getByRole('button', { name: m.confirmButton }).click()

    const output = await waitForOutput(page)
    expect(output.state, output.text).toBe('ok')
    const result = JSON.parse(output.text) as { userOpHash: string; status: string; txHash?: string }
    expect(result.status).toBe('confirmed')
    expect(result.userOpHash).toBe(network.userOpHash)
    expect(result.txHash).toBe(network.txHash)

    const sent = network.bundler.filter((call) => call.method === 'eth_sendUserOperation')
    expect(sent).toHaveLength(1)
    const operation = (sent[0]?.params as [{ sender: string }])[0]
    expect(operation.sender.toLowerCase()).toBe(VECTOR.safeAddress.toLowerCase())
    // Sponsored: the paymaster was asked, and no token approval was added.
    expect(network.paymaster.length).toBeGreaterThan(0)

    const types = (await hostMessages(page)).map((message) => (message as { type?: string }).type)
    expect(types).toEqual(expect.arrayContaining(['execute-sent', 'execute-status']))
    expect(consoleErrors).toEqual([])
  })

  test('cancel on the confirm screen sends nothing', async ({ page, wallet, network }) => {
    void wallet
    await openHost(page)
    await fillTransfer(page)
    await page.locator('#send').click()
    await page.frameLocator('iframe').getByRole('button', { name: m.cancel }).click()

    const output = await waitForOutput(page)
    expect(output.state).toBe('error')
    expect(output.text).toMatch(/^rejected:/)
    expect(network.bundler).toEqual([])
    expect(network.paymaster).toEqual([])
  })

  test('a transfer of any other token is denied by policy and nothing reaches the bundler', async ({
    page,
    wallet,
    network,
  }) => {
    void wallet
    await openHost(page)
    await fillTransfer(page, { token: `0x${'3'.repeat(40)}` })
    await page.locator('#send').click()
    await page.frameLocator('iframe').getByRole('button', { name: m.confirmButton }).click()

    const output = await waitForOutput(page)
    expect(output.state).toBe('error')
    expect(output.text).toMatch(/^denied:/)
    expect(network.bundler).toEqual([])
    expect(network.paymaster).toEqual([])
    const types = (await hostMessages(page)).map((message) => (message as { type?: string }).type)
    expect(types).not.toContain('execute-sent')
  })

  test('a bundler that rejects the operation ends as failed with no execute-sent', async ({
    page,
    wallet,
    network,
  }) => {
    void wallet
    network.bundlerFails = true
    await openHost(page)
    await fillTransfer(page)
    await page.locator('#send').click()
    await page.frameLocator('iframe').getByRole('button', { name: m.confirmButton }).click()

    const output = await waitForOutput(page)
    expect(output.state).toBe('error')
    expect(output.text).toMatch(/^failed:/)
    const types = (await hostMessages(page)).map((message) => (message as { type?: string }).type)
    expect(types).not.toContain('execute-sent')
  })
})
