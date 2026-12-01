import type { Call, Locale, ResolvedLocale } from '../protocol/index.js'
import type { DecodedCall } from './decoders/index.js'
import type { AssetDisplay } from './ui-port.js'

export type ConfirmRow = { label: string; value: string }
export type ConfirmView = {
  title: string
  rows: ConfirmRow[]
  operations: { title: string; rows: ConfirmRow[] }[]
}

// Identical to the type of the wallet module; reconciled when it is merged.
type GasConfig =
  | { mode: 'sponsored'; sponsorshipPolicyId?: string }
  | { mode: 'token'; paymasterAddress: string; paymasterToken: string; maxFee: bigint }

// Builds what the confirmation screen shows, only from what the signer decoded.
// A rejection or a throw ends the request: no screen is shown without a view.
export type Presenter = (input: {
  calls: readonly { call: Call; decoded: DecodedCall }[]
  safeAddress: string
  chainId: number
  locale: ResolvedLocale
  hostOrigin: string
  gas: GasConfig
}) => Promise<ConfirmView>

const defaultChainName = (chainId: number): string => `Chain ${chainId}`

// Generic wording, technical on purpose: an app that serves end users passes
// its own presenter.
export function createDefaultPresenter(options: {
  asset: AssetDisplay
  chainName?: (chainId: number) => string
}): Presenter {
  const chainName = options.chainName ?? defaultChainName
  const { asset } = options
  return async ({ calls, safeAddress, chainId, locale, hostOrigin, gas }) => {
    const m = MESSAGES[locale.language]
    const rows: ConfirmRow[] = [
      { label: m.requestedBy, value: shortHost(hostOrigin) },
      { label: m.network, value: chainName(chainId) },
      { label: m.safe, value: safeAddress },
      {
        label: m.calls,
        value: formatAmount(BigInt(calls.length), 0, locale.tag),
      },
    ]
    if (gas.mode === 'token') {
      // The fee is shown in the asset's symbol and scale: refuse when the
      // paymaster charges anything else, or the amount would be mislabelled.
      if (gas.paymasterToken.toLowerCase() !== asset.address.toLowerCase()) {
        throw new RangeError('gas token is not the configured asset')
      }
      rows.push({
        label: m.maxFee,
        value: `${formatAmount(gas.maxFee, asset.decimals, locale.tag)} ${asset.symbol}`,
      })
    }
    return {
      title: m.confirmTitle,
      rows,
      operations: calls.map(({ call, decoded }) =>
        describeCall(call, decoded, asset, locale)
      ),
    }
  }
}

// A message is shown exactly as received: the signer signs these bytes.
export function presentMessage(input: {
  message: string
  safeAddress: string
  hostOrigin: string
  locale: ResolvedLocale
}): ConfirmView {
  const m = MESSAGES[input.locale.language]
  return {
    title: m.signTitle,
    rows: [
      { label: m.requestedBy, value: shortHost(input.hostOrigin) },
      { label: m.safe, value: input.safeAddress },
      { label: m.message, value: input.message },
    ],
    operations: [],
  }
}

// --- formatting ---

const MAX_DECIMALS = 36

function formatUnits(value: bigint, decimals: number): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) {
    throw new RangeError(
      `decimals must be an integer from 0 to ${MAX_DECIMALS}`
    )
  }
  if (value < 0n) throw new RangeError('value must not be negative')
  const digits = value.toString()
  if (decimals === 0) return digits
  const padded = digits.padStart(decimals + 1, '0')
  const whole = padded.slice(0, padded.length - decimals)
  const fraction = padded.slice(padded.length - decimals).replace(/0+$/, '')
  return fraction === '' ? whole : `${whole}.${fraction}`
}

// The exact decimal string goes to Intl, so digits beyond 2^53 survive. Intl
// accepts a decimal string (ES2023), which this project's `lib` does not type.
function formatAmount(value: bigint, decimals: number, tag: string): string {
  const decimal = formatUnits(value, decimals)
  if (!/^[0-9]+(\.[0-9]+)?$/.test(decimal)) {
    throw new RangeError('value is not a decimal')
  }
  return new Intl.NumberFormat(tag, {
    maximumFractionDigits: decimals,
    minimumFractionDigits: 0,
    useGrouping: true,
  }).format(decimal as unknown as number)
}

type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & {
  other: string
}

const MILLION = 1_000_000n

// Intl takes a Number, and from 1e20 on it picks the wrong category for
// some languages (pt answers `one`). Above 2^53 only two facts decide the
// category: the value is not 0 or 1, and whether it is a whole million.
function pluralOperand(count: bigint): number {
  if (count <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(count)
  return count % MILLION === 0n ? Number(MILLION) : 2
}

function counted(count: bigint, tag: string, forms: PluralForms): string {
  const category = new Intl.PluralRules(tag).select(pluralOperand(count))
  return `${formatAmount(count, 0, tag)} ${forms[category] ?? forms.other}`
}

// Only for titles; the full address always sits in a row.
function shortAddress(address: string): string {
  return /^0x[0-9a-fA-F]{40}$/.test(address)
    ? `${address.slice(0, 6)}…${address.slice(-4)}`
    : address
}

function shortHost(origin: string): string {
  try {
    return new URL(origin).host || origin
  } catch {
    return origin
  }
}

// --- describing a call ---

const isAsset = (target: string, asset: AssetDisplay): boolean =>
  target.toLowerCase() === asset.address.toLowerCase()

function describeCall(
  call: Call,
  decoded: DecodedCall,
  asset: AssetDisplay,
  locale: ResolvedLocale
): { title: string; rows: ConfirmRow[] } {
  const { tag } = locale
  const m = MESSAGES[locale.language]
  const { labels } = m
  const money = (value: bigint): string =>
    `${formatAmount(value, asset.decimals, tag)} ${asset.symbol}`
  const sharesRow = (value: bigint): ConfirmRow => ({
    label: labels.shares,
    value: m.rawUnits(value, tag),
  })
  const row = (label: string, value: string): ConfirmRow => ({ label, value })
  const described = ((): { title: string; rows: ConfirmRow[] } => {
    switch (decoded.kind) {
      case 'erc20.transfer':
        return isAsset(decoded.target, asset)
          ? {
              title: m.describe.sendAsset(money(decoded.amount)),
              rows: [row(labels.to, decoded.to)],
            }
          : {
              title: m.describe.sendOther(decoded.amount, tag),
              rows: [
                row(labels.token, decoded.target),
                row(labels.to, decoded.to),
              ],
            }
      case 'erc20.approve':
        return isAsset(decoded.target, asset)
          ? {
              title: m.describe.allowAsset(
                shortAddress(decoded.spender),
                money(decoded.amount)
              ),
              rows: [row(labels.spender, decoded.spender)],
            }
          : {
              title: m.describe.allowOther(
                shortAddress(decoded.spender),
                decoded.amount,
                tag
              ),
              rows: [
                row(labels.token, decoded.target),
                row(labels.spender, decoded.spender),
              ],
            }
      case 'erc4626.deposit':
        return {
          // The decoder cannot know which token the vault takes: the amount
          // stays in raw units, never in the configured asset.
          title: m.describe.deposit(decoded.assets, tag),
          rows: [
            row(labels.amount, m.rawUnits(decoded.assets, tag)),
            row(labels.vault, decoded.target),
            row(labels.receiver, decoded.receiver),
          ],
        }
      case 'erc4626.redeem':
        return {
          title: m.describe.redeem(decoded.shares, tag),
          rows: [
            sharesRow(decoded.shares),
            row(labels.vault, decoded.target),
            row(labels.receiver, decoded.receiver),
            row(labels.owner, decoded.owner),
          ],
        }
      case 'erc7540.requestRedeem':
        return {
          title: m.describe.requestRedeem(decoded.shares, tag),
          rows: [
            sharesRow(decoded.shares),
            row(labels.vault, decoded.target),
            row(labels.controller, decoded.controller),
            row(labels.owner, decoded.owner),
          ],
        }
    }
  })()
  // The decoders ignore `value`; a call that also moves native currency must
  // say so, or the screen would hide part of what the user signs.
  if (/^[0-9]+$/.test(call.value) && BigInt(call.value) > 0n) {
    described.rows.push(
      row(labels.nativeValue, formatAmount(BigInt(call.value), 0, tag))
    )
  } else if (!/^[0-9]+$/.test(call.value)) {
    described.rows.push(row(labels.nativeValue, call.value))
  }
  return described
}

// --- wording ---

type Messages = {
  requestedBy: string
  network: string
  safe: string
  calls: string
  maxFee: string
  confirmTitle: string
  signTitle: string
  message: string
  labels: {
    to: string
    token: string
    spender: string
    vault: string
    receiver: string
    owner: string
    controller: string
    shares: string
    amount: string
    nativeValue: string
  }
  rawUnits: (count: bigint, tag: string) => string
  describe: {
    sendAsset: (money: string) => string
    sendOther: (rawAmount: bigint, tag: string) => string
    allowAsset: (spender: string, money: string) => string
    allowOther: (spender: string, rawAmount: bigint, tag: string) => string
    deposit: (rawAmount: bigint, tag: string) => string
    redeem: (shares: bigint, tag: string) => string
    requestRedeem: (shares: bigint, tag: string) => string
  }
}

const EN_UNITS: PluralForms = { one: 'raw unit', other: 'raw units' }
const EN_SHARES: PluralForms = { one: 'vault share', other: 'vault shares' }
const ES_UNITS: PluralForms = {
  one: 'unidad base',
  other: 'unidades base',
  many: 'de unidades base',
}
const ES_SHARES: PluralForms = {
  one: 'participación',
  other: 'participaciones',
  many: 'de participaciones',
}
const PT_UNITS: PluralForms = {
  one: 'unidade base',
  other: 'unidades base',
  many: 'de unidades base',
}
const PT_SHARES: PluralForms = {
  one: 'cota',
  other: 'cotas',
  many: 'de cotas',
}

const en: Messages = {
  requestedBy: 'Requested by',
  network: 'Network',
  safe: 'Safe',
  calls: 'Calls',
  maxFee: 'Max network fee',
  confirmTitle: 'Confirm transaction',
  signTitle: 'Sign message',
  message: 'Message',
  labels: {
    to: 'To',
    token: 'Token',
    spender: 'Spender',
    vault: 'Vault',
    receiver: 'Receiver',
    owner: 'Owner',
    controller: 'Controller',
    shares: 'Shares',
    amount: 'Amount',
    nativeValue: 'Native value (wei)',
  },
  rawUnits: (count, tag) => counted(count, tag, EN_UNITS),
  describe: {
    sendAsset: (money) => `Send ${money}`,
    sendOther: (rawAmount, tag) =>
      `Send ${counted(rawAmount, tag, EN_UNITS)} of another token`,
    allowAsset: (spender, money) => `Allow ${spender} to use ${money}`,
    allowOther: (spender, rawAmount, tag) =>
      `Allow ${spender} to use ${counted(rawAmount, tag, EN_UNITS)} of another token`,
    deposit: (rawAmount, tag) =>
      `Deposit ${counted(rawAmount, tag, EN_UNITS)} of the vault's asset`,
    redeem: (shares, tag) => `Withdraw ${counted(shares, tag, EN_SHARES)}`,
    requestRedeem: (shares, tag) =>
      `Request withdrawal of ${counted(shares, tag, EN_SHARES)}`,
  },
}

const es: Messages = {
  requestedBy: 'Solicitado por',
  network: 'Red',
  safe: 'Safe',
  calls: 'Operaciones',
  maxFee: 'Comisión de red máxima',
  confirmTitle: 'Confirma la transacción',
  signTitle: 'Firma el mensaje',
  message: 'Mensaje',
  labels: {
    to: 'Para',
    token: 'Token',
    spender: 'Autorizado',
    vault: 'Bóveda',
    receiver: 'Receptor',
    owner: 'Propietario',
    controller: 'Controlador',
    shares: 'Participaciones',
    amount: 'Cantidad',
    nativeValue: 'Valor nativo (wei)',
  },
  rawUnits: (count, tag) => counted(count, tag, ES_UNITS),
  describe: {
    sendAsset: (money) => `Enviar ${money}`,
    sendOther: (rawAmount, tag) =>
      `Enviar ${counted(rawAmount, tag, ES_UNITS)} de otro token`,
    allowAsset: (spender, money) => `Permitir que ${spender} use ${money}`,
    allowOther: (spender, rawAmount, tag) =>
      `Permitir que ${spender} use ${counted(rawAmount, tag, ES_UNITS)} de otro token`,
    deposit: (rawAmount, tag) =>
      `Depositar ${counted(rawAmount, tag, ES_UNITS)} del activo de la bóveda`,
    redeem: (shares, tag) =>
      `Retirar ${counted(shares, tag, ES_SHARES)} de la bóveda`,
    requestRedeem: (shares, tag) =>
      `Solicitar el retiro de ${counted(shares, tag, ES_SHARES)} de la bóveda`,
  },
}

const pt: Messages = {
  requestedBy: 'Solicitado por',
  network: 'Rede',
  safe: 'Safe',
  calls: 'Operações',
  maxFee: 'Taxa de rede máxima',
  confirmTitle: 'Confirme a transação',
  signTitle: 'Assine a mensagem',
  message: 'Mensagem',
  labels: {
    to: 'Para',
    token: 'Token',
    spender: 'Autorizado',
    vault: 'Cofre',
    receiver: 'Destinatário',
    owner: 'Proprietário',
    controller: 'Controlador',
    shares: 'Cotas',
    amount: 'Quantidade',
    nativeValue: 'Valor nativo (wei)',
  },
  rawUnits: (count, tag) => counted(count, tag, PT_UNITS),
  describe: {
    sendAsset: (money) => `Enviar ${money}`,
    sendOther: (rawAmount, tag) =>
      `Enviar ${counted(rawAmount, tag, PT_UNITS)} de outro token`,
    allowAsset: (spender, money) => `Permitir que ${spender} use ${money}`,
    allowOther: (spender, rawAmount, tag) =>
      `Permitir que ${spender} use ${counted(rawAmount, tag, PT_UNITS)} de outro token`,
    deposit: (rawAmount, tag) =>
      `Depositar ${counted(rawAmount, tag, PT_UNITS)} do ativo do cofre`,
    redeem: (shares, tag) =>
      `Resgatar ${counted(shares, tag, PT_SHARES)} do cofre`,
    requestRedeem: (shares, tag) =>
      `Solicitar o resgate de ${counted(shares, tag, PT_SHARES)} do cofre`,
  },
}

const MESSAGES: Record<Locale, Messages> = { en, es, pt }
