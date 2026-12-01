import type { Call } from '../../protocol/index.js'
import type { CallDecoder } from './index.js'
import {
  readSelector,
  splitWords,
  wordToAddress,
  wordToUint,
} from './abi-words.js'

const DEPOSIT = '0x6e553f65'
const REDEEM = '0xba087652'

export const erc4626DepositDecoder: CallDecoder = (call: Call) => {
  if (readSelector(call.data) !== DEPOSIT) return null
  const words = splitWords(call.data, 2)
  const receiver = words ? wordToAddress(words[1]!) : null
  if (!words || !receiver) return null
  return {
    kind: 'erc4626.deposit',
    target: call.to.toLowerCase(),
    assets: wordToUint(words[0]!),
    receiver,
  }
}

export const erc4626RedeemDecoder: CallDecoder = (call: Call) => {
  if (readSelector(call.data) !== REDEEM) return null
  const words = splitWords(call.data, 3)
  const receiver = words ? wordToAddress(words[1]!) : null
  const owner = words ? wordToAddress(words[2]!) : null
  if (!words || !receiver || !owner) return null
  return {
    kind: 'erc4626.redeem',
    target: call.to.toLowerCase(),
    shares: wordToUint(words[0]!),
    receiver,
    owner,
  }
}
