import { verifyPersonalMessage } from '../../../packages/wdk-web-core/src/signer/wallet/wdk-account'
import {
  attachAuthenticator,
  expect,
  hostMessages,
  signerReceived,
  MESSAGES,
  openHost,
  readSignerStore,
  readHostWallet,
  test,
  waitForOutput,
} from '../fixtures'

const m = MESSAGES.en

test.describe('create', () => {
  test.describe.configure({ timeout: 90_000 })

  test('the popup shows the host label as text; the host gets a wallet it can verify', async ({
    page,
    context,
    consoleErrors,
  }) => {
    await attachAuthenticator(page)
    await openHost(page)

    const popupAttached = new Promise<void>((resolve) => {
      page.once('popup', (popup) => {
        void attachAuthenticator(popup).then(() => resolve())
      })
    })
    const popupPromise = page.waitForEvent('popup')
    await page.locator('#create').click()
    const popup = await popupPromise
    await popupAttached

    await expect(popup.getByRole('heading', { name: m.createTitle })).toBeVisible()
    // The screen is up, so the popup has the host's challenge: keep a copy before the popup closes.
    const received = await signerReceived(popup)
    await expect(popup.locator('.wdkw-value', { hasText: 'Example wallet' })).toHaveText('Example wallet')
    await popup.getByRole('button', { name: m.createButton }).click()

    const output = await waitForOutput(page)
    expect(output.state, output.text).toBe('ok')
    const shown = JSON.parse(output.text) as { safeAddress: string; ownerAddress: string }
    expect(shown.safeAddress).toMatch(/^0x[0-9a-f]{40}$/)

    // What the host stored is what the signer sent: the address and an encrypted seed, nothing else.
    const stored = await readHostWallet(page)
    expect(stored).not.toBeNull()
    expect(Object.keys(stored ?? {}).sort()).toEqual(['encryptedSeed', 'safeAddress'])
    expect(stored?.safeAddress).toBe(shown.safeAddress)
    expect(stored?.encryptedSeed).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)

    // The signer proved it controls the owner key: the signature recovers to the owner address,
    // over the very challenge the host sent.
    const messages = (await hostMessages(page)) as { type?: string }[]
    const created = messages.find((message) => message.type === 'wallet-created') as
      | { ownerAddress: string; ownerSignature: string; nonce: string; encryptedSeed: string; safeAddress: string }
      | undefined
    expect(created).toBeDefined()
    const context1 = received.find((message) => message.type === 'create-context') as
      | { challenge: { message: string; nonce: string } }
      | undefined
    expect(context1).toBeDefined()
    expect(created?.nonce).toBe(context1?.challenge.nonce)
    expect(created?.ownerAddress).toBe(shown.ownerAddress)
    expect(
      await verifyPersonalMessage({
        address: created?.ownerAddress ?? '',
        message: context1?.challenge.message ?? '',
        signature: created?.ownerSignature ?? '',
      })
    ).toBe(true)
    expect(created?.encryptedSeed).toBe(stored?.encryptedSeed)

    // The signer keeps its own copy, encrypted, in its own origin's database and nowhere else.
    const reader = await context.newPage()
    const dump = await readSignerStore(reader)
    expect(dump.databases).toContain('wdk-web-passkey')
    expect(dump.keys).toEqual([shown.safeAddress])
    expect(dump.values).toEqual([stored?.encryptedSeed])
    expect(dump.localStorageLength).toBe(0)
    expect(dump.sessionStorageLength).toBe(0)
    expect(consoleErrors).toEqual([])
  })

  test('cancel in the popup reaches the host as rejected and nothing is stored', async ({ page, context }) => {
    await attachAuthenticator(page)
    await openHost(page)
    const popupAttached = new Promise<void>((resolve) => {
      page.once('popup', (popup) => {
        void attachAuthenticator(popup).then(() => resolve())
      })
    })
    const popupPromise = page.waitForEvent('popup')
    await page.locator('#create').click()
    const popup = await popupPromise
    await popupAttached
    await popup.getByRole('button', { name: m.cancel }).click()

    const output = await waitForOutput(page)
    expect(output.state).toBe('error')
    expect(output.text).toMatch(/^rejected:/)
    expect(await readHostWallet(page)).toBeNull()
    const dump = await readSignerStore(await context.newPage())
    expect(dump.keys).toEqual([])
  })
})
