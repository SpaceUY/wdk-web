export function isFromOrigin(
  event: MessageEvent,
  trustedOrigin: string
): boolean {
  let expected: string
  try {
    expected = new URL(trustedOrigin).origin
  } catch {
    return false
  }
  if (expected === 'null' || event.origin === 'null') return false
  return event.origin === expected
}
