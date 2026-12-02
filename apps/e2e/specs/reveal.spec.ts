import {
  expect,
  hostMessages,
  MESSAGES,
  openHost,
  test,
  VECTOR,
  waitForOutput,
} from '../fixtures'

const m = MESSAGES.en
const WORDS = VECTOR.mnemonic.split(' ')

async function openPhrase(page: import('@playwright/test').Page): Promise<void> {
  await openHost(page)
  await page.locator('#reveal').click()
  const frame = page.frameLocator('iframe')
  await expect(frame.getByRole('heading', { name: m.revealTitle })).toBeVisible()
  await frame.getByRole('button', { name: m.revealButton }).click()
  await expect(frame.getByRole('heading', { name: m.phraseTitle })).toBeVisible()
}

// Everything the host page can read about the phrase: its text, its storage, what it received.
async function hostSideLeaks(page: import('@playwright/test').Page): Promise<string> {
  const dom = await page.evaluate(() => ({
    text: document.body.innerText,
    html: document.documentElement.outerHTML.replace(/<iframe[^>]*>/g, ''),
    storage: JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
  }))
  return [dom.text, dom.html, dom.storage, JSON.stringify(await hostMessages(page))].join('\n')
}

test.describe('reveal', () => {
  test.describe.configure({ timeout: 90_000 })

  test('the words are in the signer frame only, and the host hears "revealed" without them', async ({
    page,
    wallet,
    consoleErrors,
  }) => {
    void wallet
    await openPhrase(page)
    const frame = page.frameLocator('iframe')
    await expect(frame.locator('.wdkw-word')).toHaveText(WORDS)

    const leaks = await hostSideLeaks(page)
    for (const word of ['lizard', 'kidney', 'cinnamon', 'gadget']) expect(leaks).not.toContain(word)

    await frame.getByRole('button', { name: m.doneButton }).click()
    const output = await waitForOutput(page)
    expect(output.state, output.text).toBe('ok')
    const revealed = (await hostMessages(page)).filter((message) => (message as { type?: string }).type === 'revealed')
    expect(revealed).toHaveLength(1)
    expect(Object.keys(revealed[0] as object).sort()).toEqual(['id', 'type', 'v'])
    await expect(frame.locator('.wdkw-word')).toHaveCount(0)
    expect(await hostSideLeaks(page)).not.toContain('lizard')
    expect(consoleErrors).toEqual([])
  })

  test('closing the dialog wipes the words from the signer frame', async ({ page, wallet }) => {
    void wallet
    await openPhrase(page)
    const frame = page.frameLocator('iframe')
    await expect(frame.locator('.wdkw-word')).toHaveCount(WORDS.length)

    // The user dismisses the dialog (Escape): the SDK tells the signer to wipe everything.
    await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.close())
    await expect(frame.locator('.wdkw-word')).toHaveCount(0)
    await expect(frame.locator('#view')).toBeEmpty()

    const output = await waitForOutput(page)
    expect(output.state).toBe('error')
    expect(output.text).toMatch(/^rejected:/)
    const types = (await hostMessages(page)).map((message) => (message as { type?: string }).type)
    expect(types).not.toContain('revealed')
  })

  test('cancel on the intro screen reveals nothing', async ({ page, wallet }) => {
    void wallet
    await openHost(page)
    await page.locator('#reveal').click()
    const frame = page.frameLocator('iframe')
    await frame.getByRole('button', { name: m.cancel }).click()

    const output = await waitForOutput(page)
    expect(output.text).toMatch(/^rejected:/)
    await expect(frame.locator('.wdkw-word')).toHaveCount(0)
  })
})
