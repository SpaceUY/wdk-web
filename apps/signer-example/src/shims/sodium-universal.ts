// WDK only uses sodium_memzero (wdk-wallet-evm/src/memory-safe/signing-key.js) to wipe key bytes.
// In a browser, zero-filling the buffer is the same guarantee JS can give.
export function sodium_memzero(buf: Uint8Array): void {
  buf.fill(0)
}
