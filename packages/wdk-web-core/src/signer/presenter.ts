import type { Call, ResolvedLocale } from '../protocol/index.js'
import type { DecodedCall } from './decoders/index.js'
import { formatAmount, shortHost } from './ui/format.js'
import { MESSAGES } from './ui/messages.js'
import type { AssetDisplay } from './ui-port.js'
import type { GasConfig } from './wallet/index.js'

export type ConfirmRow = { label: string; value: string }
export type ConfirmView = {
  title: string
  rows: ConfirmRow[]
  operations: { title: string; rows: ConfirmRow[] }[]
}

// Builds what the confirmation screen shows, only from what the signer decoded.
// A rejection or a throw ends the request: no screen is shown without a view.
export type Presenter = (input: {
  calls: readonly { call: Call; decoded: DecodedCall }[]
  safeAddress: string
  chainId: number
  locale: ResolvedLocale
  hostOrigin: string
  gas: GasConfig
  // From the request, not verified here: a presenter that relies on it checks it.
  attestation?: string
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

// Only for titles; the full address always sits in a row.
function shortAddress(address: string): string {
  return /^0x[0-9a-fA-F]{40}$/.test(address)
    ? `${address.slice(0, 6)}…${address.slice(-4)}`
    : address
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
