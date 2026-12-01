// Read-only ERC-20 lookups over plain JSON-RPC: no key needed, so the signer can show the token,
// the balance and the max fee on its confirmation screen before asking for the passkey.

export type TokenInfo = { address: string; symbol: string; decimals: number }

async function ethCall(rpcUrl: string, to: string, data: string): Promise<string> {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }),
  })
  const json = (await res.json()) as { result?: string; error?: { message?: string } }
  if (typeof json.result !== 'string') throw new Error(json.error?.message ?? `RPC error ${res.status}`)
  return json.result
}

// ABI-encoded `string` return value (offset, length, bytes).
function decodeString(hex: string): string {
  const body = hex.startsWith('0x') ? hex.slice(2) : hex
  if (body.length < 128) return ''
  const length = parseInt(body.slice(64, 128), 16)
  const bytes = body.slice(128, 128 + length * 2).match(/../g) ?? []
  return new TextDecoder().decode(Uint8Array.from(bytes, (b) => parseInt(b, 16)))
}

export async function getTokenInfo(rpcUrl: string, address: string): Promise<TokenInfo> {
  const [decimals, symbol] = await Promise.all([
    ethCall(rpcUrl, address, '0x313ce567'), // decimals()
    ethCall(rpcUrl, address, '0x95d89b41').catch(() => '0x'), // symbol()
  ])
  return { address, decimals: Number(BigInt(decimals)), symbol: decodeString(symbol) || 'tokens' }
}

export async function getTokenBalance(rpcUrl: string, token: string, owner: string): Promise<bigint> {
  const data = '0x70a08231' + owner.slice(2).toLowerCase().padStart(64, '0') // balanceOf(owner)
  return BigInt(await ethCall(rpcUrl, token, data))
}

export function parseUnits(value: string, decimals: number): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim())
  if (!match) throw new Error('Enter an amount like 1.5')
  const fraction = match[2] ?? ''
  if (fraction.length > decimals) throw new Error(`Use at most ${decimals} decimals`)
  return BigInt(match[1]) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0') || '0')
}

export function formatUnits(value: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals)
  const fraction = (value % base).toString().padStart(decimals, '0').replace(/0+$/, '')
  return fraction ? `${value / base}.${fraction}` : `${value / base}`
}

export const isAddress = (value: string) => /^0x[0-9a-fA-F]{40}$/.test(value)
