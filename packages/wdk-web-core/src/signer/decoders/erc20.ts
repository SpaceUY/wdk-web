import type { Call } from '../../protocol/index.js'
import type { CallDecoder } from './index.js'
import {
  readSelector,
  splitWords,
  wordToAddress,
  wordToUint,
} from './abi-words.js'

const TRANSFER = '0xa9059cbb'
const APPROVE = '0x095ea7b3'

// A known selector with malformed arguments is undecodable (null), never a
// partial decoding: the batch it belongs to is refused.
export const erc20TransferDecoder: CallDecoder = (call: Call) => {
  if (readSelector(call.data) !== TRANSFER) return null
  const words = splitWords(call.data, 2)
  const to = words ? wordToAddress(words[0]!) : null
  if (!words || !to) return null
  return {
    kind: 'erc20.transfer',
    target: call.to.toLowerCase(),
    to,
    amount: wordToUint(words[1]!),
  }
}

export const erc20ApproveDecoder: CallDecoder = (call: Call) => {
  if (readSelector(call.data) !== APPROVE) return null
  const words = splitWords(call.data, 2)
  const spender = words ? wordToAddress(words[0]!) : null
  if (!words || !spender) return null
  return {
    kind: 'erc20.approve',
    target: call.to.toLowerCase(),
    spender,
    amount: wordToUint(words[1]!),
  }
}
