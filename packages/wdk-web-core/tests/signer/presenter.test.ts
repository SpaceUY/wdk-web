import { describe, expect, it } from 'vitest'
import {
  createDefaultPresenter,
  presentMessage,
  type ConfirmView,
} from '../../src/signer/presenter.js'
import {
  decodeCall,
} from '../../src/signer/decoders/index.js'
import type { Call, ResolvedLocale } from '../../src/protocol/index.js'

const SAFE = `0x${'aa'.repeat(20)}`
const OTHER = `0x${'bb'.repeat(20)}`
const ASSET = `0x${'11'.repeat(20)}`
const NOT_ASSET = `0x${'44'.repeat(20)}`
const VAULT = `0x${'33'.repeat(20)}`
const SHORT_VAULT = '0x3333…3333'
const HOST = 'https://app.example.test:8443'

const EN: ResolvedLocale = { language: 'en', tag: 'en-US' }
const ES: ResolvedLocale = { language: 'es', tag: 'es-ES' }
const PT: ResolvedLocale = { language: 'pt', tag: 'pt-BR' }

const word = (value: string | bigint): string =>
  (typeof value === 'bigint'
    ? value.toString(16)
    : value.replace(/^0x/, '')
  ).padStart(64, '0')
const call = (
  to: string,
  selector: string,
  args: (string | bigint)[],
  value = '0'
): Call => ({ to, value, data: `${selector}${args.map(word).join('')}` })

const transfer = (token: string, to: string, amount: bigint) =>
  call(token, '0xa9059cbb', [to, amount])
const approve = (token: string, spender: string, amount: bigint) =>
  call(token, '0x095ea7b3', [spender, amount])
const deposit = (vault: string, assets: bigint, receiver: string) =>
  call(vault, '0x6e553f65', [assets, receiver])
const redeem = (vault: string, shares: bigint) =>
  call(vault, '0xba087652', [shares, SAFE, OTHER])
const requestRedeem = (vault: string, shares: bigint) =>
  call(vault, '0x7d41c86e', [shares, SAFE, OTHER])

const presenter = createDefaultPresenter({
  asset: { address: ASSET, symbol: 'USDX', decimals: 6 },
})

const present = (
  calls: Call[],
  options: {
    locale?: ResolvedLocale
    gas?: Parameters<typeof presenter>[0]['gas']
    chainId?: number
    hostOrigin?: string
  } = {}
): Promise<ConfirmView> =>
  presenter({
    calls: calls.map((c) => {
      const decoded = decodeCall(c)
      if (decoded === null) throw new Error('fixture must decode')
      return { call: c, decoded }
    }),
    safeAddress: SAFE,
    chainId: options.chainId ?? 11155111,
    locale: options.locale ?? EN,
    hostOrigin: options.hostOrigin ?? HOST,
    gas: options.gas ?? { mode: 'sponsored' },
  })

const allText = (view: ConfirmView): string =>
  JSON.stringify([view.title, view.rows, view.operations])

describe('default presenter', () => {
  it('shows host, network, safe and the number of calls', async () => {
    const view = await present([transfer(ASSET, OTHER, 1_500_000n)])
    expect(view.rows).toEqual([
      { label: 'Requested by', value: 'app.example.test:8443' },
      { label: 'Network', value: 'Chain 11155111' },
      { label: 'Safe', value: SAFE },
      { label: 'Calls', value: '1' },
    ])
  })

  it('uses the chain name callback', async () => {
    const named = createDefaultPresenter({
      asset: { address: ASSET, symbol: 'USDX', decimals: 6 },
      chainName: (id) => (id === 11155111 ? 'Sepolia' : `Other ${id}`),
    })
    const view = await named({
      calls: [],
      safeAddress: SAFE,
      chainId: 11155111,
      locale: EN,
      hostOrigin: HOST,
      gas: { mode: 'sponsored' },
    })
    expect(view.rows[1]).toEqual({ label: 'Network', value: 'Sepolia' })
  })

  it('shows every operation of a batch, in order', async () => {
    const view = await present([
      approve(ASSET, VAULT, 2_000_000n),
      deposit(VAULT, 2_000_000n, SAFE),
      transfer(ASSET, OTHER, 1_500_000n),
      redeem(VAULT, 7n),
      requestRedeem(VAULT, 9n),
    ])
    expect(view.rows.at(-1)).toEqual({ label: 'Calls', value: '5' })
    expect(view.operations.map((o) => o.title)).toEqual([
      `Allow ${SHORT_VAULT} to use 2 USDX`,
      "Deposit 2,000,000 raw units of the vault's asset",
      'Send 1.5 USDX',
      'Withdraw 7 vault shares',
      'Request withdrawal of 9 vault shares',
    ])
  })

  it('shows the addresses of every operation', async () => {
    const view = await present([
      transfer(ASSET, OTHER, 1n),
      approve(ASSET, VAULT, 1n),
      deposit(VAULT, 1n, OTHER),
      redeem(VAULT, 1n),
      requestRedeem(VAULT, 1n),
    ])
    expect(view.operations.map((o) => o.rows)).toEqual([
      [{ label: 'To', value: OTHER }],
      [{ label: 'Spender', value: VAULT }],
      [
        { label: 'Amount', value: '1 raw unit' },
        { label: 'Vault', value: VAULT },
        { label: 'Receiver', value: OTHER },
      ],
      [
        { label: 'Shares', value: '1 raw unit' },
        { label: 'Vault', value: VAULT },
        { label: 'Receiver', value: SAFE },
        { label: 'Owner', value: OTHER },
      ],
      [
        { label: 'Shares', value: '1 raw unit' },
        { label: 'Vault', value: VAULT },
        { label: 'Controller', value: SAFE },
        { label: 'Owner', value: OTHER },
      ],
    ])
  })

  it('does not call another token the configured asset', async () => {
    const view = await present([
      transfer(NOT_ASSET, OTHER, 1_500_000n),
      approve(NOT_ASSET, VAULT, 1n),
    ])
    expect(view.operations[0]).toEqual({
      title: 'Send 1,500,000 raw units of another token',
      rows: [
        { label: 'Token', value: NOT_ASSET },
        { label: 'To', value: OTHER },
      ],
    })
    expect(view.operations[1]?.title).toBe(
      `Allow ${SHORT_VAULT} to use 1 raw unit of another token`
    )
    expect(allText(view)).not.toContain('USDX')
  })

  it('compares the asset address ignoring case', async () => {
    const mixed = createDefaultPresenter({
      asset: { address: `0x${'AB'.repeat(20)}`, symbol: 'USDX', decimals: 6 },
    })
    const view = await mixed({
      calls: [transfer(`0x${'ab'.repeat(20)}`, OTHER, 1_000_000n)].map((c) => ({
        call: c,
        decoded: decodeCall(c)!,
      })),
      safeAddress: SAFE,
      chainId: 1,
      locale: EN,
      hostOrigin: HOST,
      gas: { mode: 'sponsored' },
    })
    expect(view.operations[0]?.title).toBe('Send 1 USDX')
  })

  it('formats amounts above 2^53 exactly', async () => {
    const view = await present([
      transfer(ASSET, OTHER, 123_456_789_012_345_678_901_234_567n),
    ])
    expect(view.operations[0]?.title).toBe(
      'Send 123,456,789,012,345,678,901.234567 USDX'
    )
  })

  it('shows a non-zero native value on an operation', async () => {
    const view = await present([
      call(ASSET, '0xa9059cbb', [OTHER, 1n], '1000000000000000000'),
    ])
    expect(view.operations[0]?.rows).toContainEqual({
      label: 'Native value (wei)',
      value: '1,000,000,000,000,000,000',
    })
    const none = await present([transfer(ASSET, OTHER, 1n)])
    expect(allText(none)).not.toContain('Native value')
  })

  it('adds a max network fee row only for token gas, in the asset decimals', async () => {
    const calls = [transfer(ASSET, OTHER, 1n)]
    const sponsored = await present(calls, {
      gas: { mode: 'sponsored', sponsorshipPolicyId: 'p' },
    })
    expect(sponsored.rows.map((r) => r.label)).not.toContain('Max network fee')
    const token = await present(calls, {
      gas: {
        mode: 'token',
        paymasterAddress: OTHER,
        paymasterToken: ASSET,
        maxFee: 250_000n,
      },
    })
    expect(token.rows.at(-1)).toEqual({
      label: 'Max network fee',
      value: '0.25 USDX',
    })
  })

  it('refuses token gas when the paymaster token is not the configured asset', async () => {
    const calls = [transfer(ASSET, OTHER, 1n)]
    await expect(
      present(calls, {
        gas: {
          mode: 'token',
          paymasterAddress: OTHER,
          paymasterToken: NOT_ASSET,
          maxFee: 250_000n,
        },
      })
    ).rejects.toThrow(RangeError)
  })

  it('compares the paymaster token and the asset ignoring case', async () => {
    const mixed = createDefaultPresenter({
      asset: { address: `0x${'AB'.repeat(20)}`, symbol: 'USDX', decimals: 6 },
    })
    const view = await mixed({
      calls: [],
      safeAddress: SAFE,
      chainId: 1,
      locale: EN,
      hostOrigin: HOST,
      gas: {
        mode: 'token',
        paymasterAddress: OTHER,
        paymasterToken: `0x${'aB'.repeat(20)}`,
        maxFee: 250_000n,
      },
    })
    expect(view.rows.at(-1)).toEqual({
      label: 'Max network fee',
      value: '0.25 USDX',
    })
  })

  it('does not check the paymaster token when gas is sponsored', async () => {
    const view = await present([transfer(ASSET, OTHER, 1n)], {
      gas: { mode: 'sponsored' },
    })
    expect(view.rows.map((r) => r.label)).not.toContain('Max network fee')
  })

  it('names the spender of an approval neutrally, never as a vault', async () => {
    const asset = await present([approve(ASSET, OTHER, 1_000_000n)])
    expect(asset.operations[0]?.title).toBe('Allow 0xbbbb…bbbb to use 1 USDX')
    const other = await present([approve(NOT_ASSET, OTHER, 1n)])
    expect(other.operations[0]?.title).toBe(
      'Allow 0xbbbb…bbbb to use 1 raw unit of another token'
    )
    for (const locale of [EN, ES, PT]) {
      const view = await present([approve(ASSET, OTHER, 1n)], { locale })
      expect(view.operations[0]?.title.toLowerCase()).not.toMatch(
        /vault|bóveda|cofre/
      )
    }
  })

  it('does not call a vault deposit amount the configured asset', async () => {
    for (const locale of [EN, ES, PT]) {
      const view = await present([deposit(VAULT, 2_500_000n, SAFE)], {
        locale,
      })
      expect(allText(view)).not.toContain('USDX')
      expect(view.operations[0]?.rows[0]?.value).not.toBe('')
    }
    const view = await present([deposit(VAULT, 2_500_000n, SAFE)])
    expect(view.operations[0]?.rows[0]).toEqual({
      label: 'Amount',
      value: '2,500,000 raw units',
    })
  })

  it('never puts gas configuration beyond the fee into the view', async () => {
    const view = await present([transfer(ASSET, OTHER, 1n)], {
      gas: {
        mode: 'token',
        paymasterAddress: `0x${'77'.repeat(20)}`,
        paymasterToken: ASSET,
        maxFee: 1n,
      },
    })
    expect(allText(view)).not.toContain('77'.repeat(20))
  })

  it('writes the wording in es and pt', async () => {
    const calls = [deposit(VAULT, 2_500_000n, SAFE), redeem(VAULT, 1n)]
    const gas = {
      mode: 'token' as const,
      paymasterAddress: OTHER,
      paymasterToken: ASSET,
      maxFee: 1_000n,
    }
    const es = await present(calls, { locale: ES, gas })
    expect(es.title).toBe('Confirma la transacción')
    expect(es.rows[0]?.label).toBe('Solicitado por')
    expect(es.rows.at(-1)?.label).toBe('Comisión de red máxima')
    expect(es.operations[0]?.title).toBe(
      'Depositar 2.500.000 unidades base del activo de la bóveda'
    )
    expect(es.operations[1]?.title).toBe('Retirar 1 participación de la bóveda')
    const pt = await present(calls, { locale: PT, gas })
    expect(pt.title).toBe('Confirme a transação')
    expect(pt.rows.at(-1)?.label).toBe('Taxa de rede máxima')
    expect(pt.operations[0]?.title).toBe(
      'Depositar 2.500.000 unidades base do ativo do cofre'
    )
    expect(pt.operations[1]?.title).toBe('Resgatar 1 cota do cofre')
  })

  it('has a label and a value on every row, in every locale', async () => {
    for (const locale of [EN, ES, PT]) {
      const view = await present(
        [
          transfer(NOT_ASSET, OTHER, 5n),
          approve(ASSET, VAULT, 5n),
          requestRedeem(VAULT, 5n),
        ],
        {
          locale,
          gas: {
            mode: 'token',
            paymasterAddress: OTHER,
            paymasterToken: ASSET,
            maxFee: 5n,
          },
        }
      )
      const rows = [...view.rows, ...view.operations.flatMap((o) => o.rows)]
      for (const row of rows) {
        expect(row.label).not.toBe('')
        expect(row.value).not.toBe('')
      }
      for (const op of view.operations) expect(op.title).not.toBe('')
    }
  })

  it('shows the origin host even when the origin is not a URL', async () => {
    const view = await present([transfer(ASSET, OTHER, 1n)], {
      hostOrigin: 'not a url',
    })
    expect(view.rows[0]?.value).toBe('not a url')
  })
})

describe('presentMessage', () => {
  it('shows the message verbatim and the host', () => {
    const message = 'Sign in to app.example.test\n  nonce: <b>1</b> & "q"'
    const view = presentMessage({
      message,
      safeAddress: SAFE,
      hostOrigin: HOST,
      locale: EN,
    })
    expect(view.title).toBe('Sign message')
    expect(view.rows).toEqual([
      { label: 'Requested by', value: 'app.example.test:8443' },
      { label: 'Safe', value: SAFE },
      { label: 'Message', value: message },
    ])
    expect(view.operations).toEqual([])
  })

  it('writes the wording in es and pt', () => {
    const input = { message: 'hola', safeAddress: SAFE, hostOrigin: HOST }
    expect(presentMessage({ ...input, locale: ES }).title).toBe(
      'Firma el mensaje'
    )
    expect(presentMessage({ ...input, locale: ES }).rows[2]?.label).toBe(
      'Mensaje'
    )
    expect(presentMessage({ ...input, locale: PT }).title).toBe(
      'Assine a mensagem'
    )
    expect(presentMessage({ ...input, locale: PT }).rows[2]?.label).toBe(
      'Mensagem'
    )
  })
})
