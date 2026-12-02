const MAX_DECIMALS = 36

export function formatUnits(value: bigint, decimals: number): string {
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

// Intl accepts a decimal string (ES2023), which this project's `lib` does not
// type.
export const isDecimal = (text: string): text is `${number}` =>
  /^[0-9]+(\.[0-9]+)?$/.test(text)

// The exact decimal string goes to Intl, so digits beyond 2^53 survive.
export function formatAmount(
  value: bigint,
  decimals: number,
  tag: string
): string {
  const decimal = formatUnits(value, decimals)
  if (!isDecimal(decimal)) throw new RangeError('value is not a decimal')
  return new Intl.NumberFormat(tag, {
    maximumFractionDigits: decimals,
    minimumFractionDigits: 0,
    useGrouping: true,
  }).format(decimal as unknown as number)
}

export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & {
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

export function pluralForm(
  count: bigint,
  tag: string,
  forms: PluralForms
): string {
  const category = new Intl.PluralRules(tag).select(pluralOperand(count))
  return forms[category] ?? forms.other
}

export function counted(
  count: bigint,
  tag: string,
  forms: PluralForms
): string {
  return `${formatAmount(count, 0, tag)} ${pluralForm(count, tag, forms)}`
}

export function shortHost(origin: string): string {
  try {
    return new URL(origin).host || origin
  } catch {
    return origin
  }
}
