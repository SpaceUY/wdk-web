import type { CallDecoder } from './index.js'
import {
  readSelector,
  splitWords,
  wordToAddress,
  wordToUint,
} from './abi-words.js'

const REQUEST_REDEEM = '0x7d41c86e'

export const erc7540RequestRedeemDecoder: CallDecoder = (call) => {
  if (readSelector(call.data) !== REQUEST_REDEEM) return null
  const words = splitWords(call.data, 3)
  const controller = words ? wordToAddress(words[1]!) : null
  const owner = words ? wordToAddress(words[2]!) : null
  if (!words || !controller || !owner) return null
  return {
    kind: 'erc7540.requestRedeem',
    target: call.to.toLowerCase(),
    shares: wordToUint(words[0]!),
    controller,
    owner,
  }
}
