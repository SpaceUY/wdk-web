import {
  PROTOCOL_VERSION,
  type Call,
  type HostToSigner,
  type RejectedCode,
  type SignerToHost,
} from './types.js'
import { matchLocale } from './locale.js'

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const ID = /^[A-Za-z0-9_-]{1,64}$/
const VALUE = /^[0-9]{1,78}$/
const DATA = /^0x([0-9a-fA-F]{2}){0,4096}$/
const HASH = /^0x[0-9a-fA-F]{64}$/
const SIGNATURE = /^0x([0-9a-fA-F]{2}){1,1024}$/
const SEED = /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const TOKEN = /^[\x21-\x7e]+$/
const ATTESTATION = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
// Something a person can see: not whitespace and not a format character
// (zero width, joiners, marks, soft hyphen, word joiner).
const VISIBLE = /[^\p{White_Space}\p{Cf}]/u

const MAX_LABEL = 64
const MAX_MESSAGE = 1024
const MAX_NONCE = 128
const MAX_TOKEN = 4096
const MAX_ATTESTATION = 8192
const MAX_CALLS = 16
const MAX_REASON = 200
const MAX_SEED = 1024
// A personal-sign over exactly 32 bytes is what Safe reads as an eth_sign
// signature over a transaction hash, so such messages are never signed (D18).
const REFUSED_MESSAGE_BYTES = 32

const REJECTED_CODES: readonly RejectedCode[] = [
  'cancelled',
  'denied-by-policy',
  'wrong-wallet',
  'invalid-request',
  'unsupported',
  'seed-unavailable',
  'failed',
]
const STATUSES = ['confirmed', 'failed', 'timeout'] as const

type UnknownRecord = Record<string, unknown>

// Own enumerable string keys only, copied into a null-prototype object: an
// inherited `id` or `type`, or a polluted Object.prototype, is never read, and
// an own `__proto__` key stays a plain key. A hostile getter yields null.
function asRecord(data: unknown): UnknownRecord | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return null
  }
  try {
    return Object.assign(Object.create(null) as UnknownRecord, data)
  } catch {
    return null
  }
}

// Extra fields are refused, not dropped: a sender that adds a field is
// speaking something this version does not understand.
function onlyKeys(record: UnknownRecord, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key))
}

function boundedString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  if (value.length < 1 || value.length > max) return null
  return value
}

function hasForbiddenCharacter(value: string, allowNewline: boolean): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      index++
      continue
    }
    if (code >= 0xdc00 && code <= 0xdfff) return true
    if (code === 0x0a && allowNewline) continue
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true
    if (code === 0x061c || code === 0xfeff) return true
    if (code >= 0x200b && code <= 0x200f) return true
    if (code === 0x2028 || code === 0x2029) return true
    if (code >= 0x202a && code <= 0x202e) return true
    if (code >= 0x2066 && code <= 0x2069) return true
  }
  return false
}

function displayText(
  value: unknown,
  max: number,
  options: { allowNewline: boolean; requireVisible: boolean }
): string | null {
  const text = boundedString(value, max)
  if (text === null) return null
  if (options.requireVisible && !VISIBLE.test(text)) return null
  if (hasForbiddenCharacter(text, options.allowNewline)) return null
  return text
}

// A message the owner key will sign as a personal message: visible, and never
// exactly 32 bytes long (D18).
function signableMessage(value: unknown): string | null {
  const message = displayText(value, MAX_MESSAGE, {
    allowNewline: true,
    requireVisible: true,
  })
  if (message === null) return null
  if (new TextEncoder().encode(message).length === REFUSED_MESSAGE_BYTES) {
    return null
  }
  return message
}

// Cuts by code points so a surrogate pair is never split.
function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  let result = ''
  let count = 0
  for (const character of text) {
    if (count === max) break
    result += character
    count++
  }
  return result
}

function matching(value: unknown, pattern: RegExp): string | null {
  if (typeof value !== 'string') return null
  return pattern.test(value) ? value : null
}

function optionalLocale(
  value: unknown
): { locale: string } | Record<never, never> {
  const resolved = matchLocale(value)
  return resolved === null ? {} : { locale: resolved.tag }
}

function parseCall(data: unknown): Call | null {
  const record = asRecord(data)
  if (!record || !onlyKeys(record, ['to', 'value', 'data'])) return null
  const to = matching(record.to, ADDRESS)
  const value = matching(record.value, VALUE)
  const callData = matching(record.data, DATA)
  if (to === null || value === null || callData === null) return null
  return { to, value, data: callData }
}

function parseCalls(data: unknown): Call[] | null {
  if (!Array.isArray(data)) return null
  if (data.length < 1 || data.length > MAX_CALLS) return null
  const calls: Call[] = []
  for (let index = 0; index < data.length; index++) {
    const call = Object.hasOwn(data, index) ? parseCall(data[index]) : null
    if (call === null) return null
    calls.push(call)
  }
  return calls
}

function parseCreateContext(record: UnknownRecord): HostToSigner | null {
  if (
    !onlyKeys(record, [
      'v',
      'type',
      'label',
      'challenge',
      'accessToken',
      'locale',
    ])
  ) {
    return null
  }
  const label = displayText(record.label, MAX_LABEL, {
    allowNewline: false,
    requireVisible: true,
  })
  const challenge = asRecord(record.challenge)
  if (label === null || challenge === null) return null
  if (!onlyKeys(challenge, ['message', 'nonce'])) return null
  const message = signableMessage(challenge.message)
  const nonce = displayText(challenge.nonce, MAX_NONCE, {
    allowNewline: false,
    requireVisible: false,
  })
  if (message === null || nonce === null) return null
  let accessToken: string | undefined
  if (record.accessToken !== undefined) {
    const token = boundedString(record.accessToken, MAX_TOKEN)
    if (token === null || !TOKEN.test(token)) return null
    accessToken = token
  }
  return {
    v: PROTOCOL_VERSION,
    type: 'create-context',
    label,
    challenge: { message, nonce },
    ...(accessToken !== undefined && { accessToken }),
    ...optionalLocale(record.locale),
  }
}

// Fields shared by the three requests that act on an existing wallet.
type WalletRequestFields = {
  expectedAddress: string
  encryptedSeed?: string
  accessToken?: string
  locale?: string
}

function parseWalletRequestFields(
  record: UnknownRecord
): WalletRequestFields | null {
  const expectedAddress = matching(record.expectedAddress, ADDRESS)
  if (expectedAddress === null) return null
  const fields: WalletRequestFields = { expectedAddress }
  if (record.encryptedSeed !== undefined) {
    const encryptedSeed = boundedString(record.encryptedSeed, MAX_SEED)
    if (encryptedSeed === null || !SEED.test(encryptedSeed)) return null
    fields.encryptedSeed = encryptedSeed
  }
  if (record.accessToken !== undefined) {
    const accessToken = boundedString(record.accessToken, MAX_TOKEN)
    if (accessToken === null || !TOKEN.test(accessToken)) return null
    fields.accessToken = accessToken
  }
  return { ...fields, ...optionalLocale(record.locale) }
}

const WALLET_REQUEST_KEYS = [
  'v',
  'type',
  'id',
  'expectedAddress',
  'encryptedSeed',
  'accessToken',
  'locale',
]

function parseExecuteRequest(
  record: UnknownRecord,
  id: string
): HostToSigner | null {
  if (!onlyKeys(record, [...WALLET_REQUEST_KEYS, 'calls', 'attestation'])) {
    return null
  }
  const calls = parseCalls(record.calls)
  const fields = parseWalletRequestFields(record)
  if (calls === null || fields === null) return null
  let attestation: string | undefined
  if (record.attestation !== undefined) {
    const token = boundedString(record.attestation, MAX_ATTESTATION)
    if (token === null || !ATTESTATION.test(token)) return null
    attestation = token
  }
  return {
    v: PROTOCOL_VERSION,
    type: 'execute-request',
    id,
    calls,
    ...(attestation !== undefined && { attestation }),
    ...fields,
  }
}

function parseSignMessageRequest(
  record: UnknownRecord,
  id: string
): HostToSigner | null {
  if (!onlyKeys(record, [...WALLET_REQUEST_KEYS, 'message'])) return null
  const message = signableMessage(record.message)
  const fields = parseWalletRequestFields(record)
  if (message === null || fields === null) return null
  return {
    v: PROTOCOL_VERSION,
    type: 'sign-message-request',
    id,
    message,
    ...fields,
  }
}

function parseRevealRequest(
  record: UnknownRecord,
  id: string
): HostToSigner | null {
  if (!onlyKeys(record, WALLET_REQUEST_KEYS)) return null
  const fields = parseWalletRequestFields(record)
  if (fields === null) return null
  return { v: PROTOCOL_VERSION, type: 'reveal-request', id, ...fields }
}

export function parseHostToSignerWithId(
  data: unknown
): { ok: HostToSigner } | { invalidId: string } | null {
  const record = asRecord(data)
  if (!record || record.v !== PROTOCOL_VERSION) return null

  if (record.type === 'create-context') {
    const message = parseCreateContext(record)
    return message ? { ok: message } : null
  }

  if (record.type === 'cancel-request') {
    if (!onlyKeys(record, ['v', 'type', 'id'])) return null
    // An absent id key means "wipe everything"; a present but unreadable id,
    // even `id: undefined`, must never be mistaken for it.
    if (!Object.hasOwn(record, 'id')) {
      return { ok: { v: PROTOCOL_VERSION, type: 'cancel-request' } }
    }
    const id = matching(record.id, ID)
    if (id === null) return null
    return { ok: { v: PROTOCOL_VERSION, type: 'cancel-request', id } }
  }

  const parse =
    record.type === 'execute-request'
      ? parseExecuteRequest
      : record.type === 'sign-message-request'
        ? parseSignMessageRequest
        : record.type === 'reveal-request'
          ? parseRevealRequest
          : null
  if (parse === null) return null
  const id = matching(record.id, ID)
  if (id === null) return null
  const message = parse(record, id)
  return message ? { ok: message } : { invalidId: id }
}

export function parseHostToSigner(data: unknown): HostToSigner | null {
  const result = parseHostToSignerWithId(data)
  return result && 'ok' in result ? result.ok : null
}

function parseReady(record: UnknownRecord): SignerToHost | null {
  if (
    !onlyKeys(record, [
      'v',
      'type',
      'supported',
      'reason',
      'chainId',
      'canExecute',
    ])
  ) {
    return null
  }
  const { supported, reason, chainId, canExecute } = record
  if (typeof supported !== 'boolean' || typeof canExecute !== 'boolean') {
    return null
  }
  if (
    typeof chainId !== 'number' ||
    !Number.isSafeInteger(chainId) ||
    chainId < 1
  ) {
    return null
  }
  if (reason === undefined) {
    return { v: PROTOCOL_VERSION, type: 'ready', supported, chainId, canExecute }
  }
  if (typeof reason !== 'string') return null
  return {
    v: PROTOCOL_VERSION,
    type: 'ready',
    supported,
    reason: truncate(reason, MAX_REASON),
    chainId,
    canExecute,
  }
}

function parseWalletCreated(record: UnknownRecord): SignerToHost | null {
  if (
    !onlyKeys(record, [
      'v',
      'type',
      'safeAddress',
      'ownerAddress',
      'ownerSignature',
      'nonce',
      'encryptedSeed',
    ])
  ) {
    return null
  }
  const safeAddress = matching(record.safeAddress, ADDRESS)
  const ownerAddress = matching(record.ownerAddress, ADDRESS)
  const ownerSignature = matching(record.ownerSignature, SIGNATURE)
  const nonce = boundedString(record.nonce, MAX_NONCE)
  const encryptedSeed = matching(record.encryptedSeed, SEED)
  if (
    safeAddress === null ||
    ownerAddress === null ||
    ownerSignature === null ||
    nonce === null ||
    encryptedSeed === null ||
    encryptedSeed.length > MAX_SEED
  ) {
    return null
  }
  return {
    v: PROTOCOL_VERSION,
    type: 'wallet-created',
    safeAddress,
    ownerAddress,
    ownerSignature,
    nonce,
    encryptedSeed,
  }
}

function parseExecuteSent(record: UnknownRecord): SignerToHost | null {
  if (!onlyKeys(record, ['v', 'type', 'id', 'userOpHash'])) return null
  const id = matching(record.id, ID)
  const userOpHash = matching(record.userOpHash, HASH)
  if (id === null || userOpHash === null) return null
  return { v: PROTOCOL_VERSION, type: 'execute-sent', id, userOpHash }
}

function parseExecuteStatus(record: UnknownRecord): SignerToHost | null {
  if (!onlyKeys(record, ['v', 'type', 'id', 'status', 'txHash'])) return null
  const id = matching(record.id, ID)
  const status = STATUSES.find((candidate) => candidate === record.status)
  if (id === null || status === undefined) return null
  if (record.txHash === undefined) {
    return { v: PROTOCOL_VERSION, type: 'execute-status', id, status }
  }
  const txHash = matching(record.txHash, HASH)
  if (txHash === null) return null
  return { v: PROTOCOL_VERSION, type: 'execute-status', id, status, txHash }
}

function parseMessageSigned(record: UnknownRecord): SignerToHost | null {
  if (
    !onlyKeys(record, [
      'v',
      'type',
      'id',
      'signature',
      'ownerAddress',
      'safeAddress',
    ])
  ) {
    return null
  }
  const id = matching(record.id, ID)
  const signature = matching(record.signature, SIGNATURE)
  const ownerAddress = matching(record.ownerAddress, ADDRESS)
  const safeAddress = matching(record.safeAddress, ADDRESS)
  if (
    id === null ||
    signature === null ||
    ownerAddress === null ||
    safeAddress === null
  ) {
    return null
  }
  return {
    v: PROTOCOL_VERSION,
    type: 'message-signed',
    id,
    signature,
    ownerAddress,
    safeAddress,
  }
}

function parseRevealed(record: UnknownRecord): SignerToHost | null {
  if (!onlyKeys(record, ['v', 'type', 'id'])) return null
  const id = matching(record.id, ID)
  if (id === null) return null
  return { v: PROTOCOL_VERSION, type: 'revealed', id }
}

function parseRejected(record: UnknownRecord): SignerToHost | null {
  if (!onlyKeys(record, ['v', 'type', 'id', 'code', 'reason'])) return null
  const code = REJECTED_CODES.find((candidate) => candidate === record.code)
  if (code === undefined || typeof record.reason !== 'string') return null
  const reason = truncate(record.reason, MAX_REASON)
  if (record.id === undefined) {
    return { v: PROTOCOL_VERSION, type: 'rejected', code, reason }
  }
  const id = matching(record.id, ID)
  if (id === null) return null
  return { v: PROTOCOL_VERSION, type: 'rejected', id, code, reason }
}

export function parseSignerToHost(data: unknown): SignerToHost | null {
  const record = asRecord(data)
  if (!record || record.v !== PROTOCOL_VERSION) return null

  switch (record.type) {
    case 'ready':
      return parseReady(record)
    case 'wallet-created':
      return parseWalletCreated(record)
    case 'execute-sent':
      return parseExecuteSent(record)
    case 'execute-status':
      return parseExecuteStatus(record)
    case 'message-signed':
      return parseMessageSigned(record)
    case 'revealed':
      return parseRevealed(record)
    case 'rejected':
      return parseRejected(record)
    default:
      return null
  }
}
