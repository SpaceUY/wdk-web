import type { Policy as WdkPolicy } from '@tetherto/wdk-policies'
import type { Call } from '../protocol/index.js'
import { decodeCall, type CallDecoder, type DecodedCall } from './decoders/index.js'

export type SignerPolicies = {
  // Replaces the default decoders when given.
  decoders?: readonly CallDecoder[]
  // Rules of `@tetherto/wdk-policies`; with none, every write is refused.
  rules: readonly WdkPolicy[]
}

export type CheckCallsResult =
  | { ok: true; decoded: { call: Call; decoded: DecodedCall }[] }
  | { ok: false; reason: string }

// The whole batch is refused when any call cannot be decoded. The reason goes
// to the host: it names the first offending call by position, target and
// selector, and nothing else about the call.
export function checkCalls(
  calls: readonly Call[],
  decoders: readonly CallDecoder[]
): CheckCallsResult {
  if (calls.length === 0) return { ok: false, reason: 'no calls to execute' }
  const decoded: { call: Call; decoded: DecodedCall }[] = []
  for (const [index, call] of calls.entries()) {
    const result = decodeCall(call, decoders)
    if (result === null) {
      return {
        ok: false,
        reason: `call ${index + 1} cannot be decoded (target ${call.to.toLowerCase()}, ${describeSelector(call.data)})`,
      }
    }
    decoded.push({ call, decoded: result })
  }
  return { ok: true, decoded }
}

function describeSelector(data: string): string {
  const selector = /^0x[0-9a-fA-F]{8}/.exec(data)?.[0].toLowerCase()
  return selector === undefined ? 'no selector' : `selector ${selector}`
}
