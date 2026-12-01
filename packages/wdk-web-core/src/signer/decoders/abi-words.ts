const WORD_HEX_LENGTH = 64
const SELECTOR_END = 10
const HEX = /^[0-9a-fA-F]*$/

export function splitWords(
  data: string,
  expectedWords: number
): string[] | null {
  if (!data.startsWith('0x')) return null
  if (data.length !== SELECTOR_END + WORD_HEX_LENGTH * expectedWords)
    return null
  if (!HEX.test(data.slice(2))) return null
  const words: string[] = []
  for (let i = 0; i < expectedWords; i++) {
    const start = SELECTOR_END + i * WORD_HEX_LENGTH
    words.push(data.slice(start, start + WORD_HEX_LENGTH))
  }
  return words
}

export function wordToAddress(word: string): string | null {
  if (!/^0{24}$/.test(word.slice(0, 24))) return null
  return `0x${word.slice(24).toLowerCase()}`
}

export function wordToUint(word: string): bigint {
  return BigInt(`0x${word}`)
}

export function readSelector(data: string): string | null {
  if (!data.startsWith('0x') || data.length < SELECTOR_END) return null
  const selector = data.slice(0, SELECTOR_END)
  return HEX.test(selector.slice(2)) ? selector.toLowerCase() : null
}
