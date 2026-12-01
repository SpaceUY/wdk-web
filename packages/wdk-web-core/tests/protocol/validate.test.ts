import { describe, expect, it } from 'vitest'
import {
  PROTOCOL_VERSION,
  parseHostToSigner,
  parseHostToSignerWithId,
  parseSignerToHost,
} from '../../src/protocol/index.js'

const ADDRESS = '0x1111111111111111111111111111111111111111'
const OTHER = '0xAbCdEf0123456789aBcDeF0123456789abcdef01'
const HASH = '0x' + 'a'.repeat(64)
const SIGNATURE = '0x' + 'ab'.repeat(65)
const SEED = 'v1.aXYZ_-09.bXYZ_-09'

type Message = Record<string, unknown>

const validCall = { to: ADDRESS, value: '0', data: '0xa9059cbb' }

const validExecute = (): Message => ({
  v: 1,
  type: 'execute-request',
  id: 'req_1-A',
  calls: [validCall],
  expectedAddress: OTHER,
})

const validSign = (): Message => ({
  v: 1,
  type: 'sign-message-request',
  id: 'req_2',
  message: 'hello',
  expectedAddress: OTHER,
})

const validReveal = (): Message => ({
  v: 1,
  type: 'reveal-request',
  id: 'req_3',
  expectedAddress: OTHER,
})

const validCreate = (): Message => ({
  v: 1,
  type: 'create-context',
  label: 'My wallet',
  challenge: { message: 'sign this', nonce: 'n-1' },
})

const validCancel = (): Message => ({ v: 1, type: 'cancel-request', id: 'c-1' })

const requests: [string, () => Message][] = [
  ['execute-request', validExecute],
  ['sign-message-request', validSign],
  ['reveal-request', validReveal],
]

function without(message: Message, path: string[]): Message {
  const copy = structuredClone(message)
  let target: Record<string, unknown> = copy
  for (const key of path.slice(0, -1)) {
    target = target[key] as Record<string, unknown>
  }
  delete target[path.at(-1) as string]
  return copy
}

describe('PROTOCOL_VERSION', () => {
  it('is 1', () => {
    expect(PROTOCOL_VERSION).toBe(1)
  })
})

describe('parseHostToSigner round trips', () => {
  it.each([
    ['create-context', validCreate()],
    ['execute-request', validExecute()],
    ['sign-message-request', validSign()],
    ['reveal-request', validReveal()],
    ['cancel-request with an id', validCancel()],
    ['cancel-request without an id', { v: 1, type: 'cancel-request' }],
  ])('accepts a valid %s', (_name, message) => {
    expect(parseHostToSigner(message)).toEqual(message)
    expect(parseHostToSignerWithId(message)).toEqual({ ok: message })
  })

  it.each(requests)('accepts every optional field on %s', (_type, make) => {
    const message = {
      ...make(),
      encryptedSeed: SEED,
      accessToken: 'token',
      locale: 'es',
    }
    expect(parseHostToSigner(message)).toEqual(message)
  })

  it('accepts empty calldata and a zero value', () => {
    const request = {
      ...validExecute(),
      calls: [{ to: ADDRESS, value: '0', data: '0x' }],
    }
    expect(parseHostToSigner(request)).toEqual(request)
  })
})

describe('host message limits (at the limit and one past it)', () => {
  const challenge = (over: Partial<{ message: string; nonce: string }>) => ({
    ...validCreate(),
    challenge: { message: 'm', nonce: 'n', ...over },
  })

  const cases: [string, (size: number) => Message, number][] = [
    ['create-context label', (n) => ({ ...validCreate(), label: 'l'.repeat(n) }), 64],
    ['challenge message', (n) => challenge({ message: 'm'.repeat(n) }), 1024],
    ['challenge nonce', (n) => challenge({ nonce: 'n'.repeat(n) }), 128],
    ['execute id', (n) => ({ ...validExecute(), id: 'a'.repeat(n) }), 64],
    ['sign id', (n) => ({ ...validSign(), id: 'a'.repeat(n) }), 64],
    ['reveal id', (n) => ({ ...validReveal(), id: 'a'.repeat(n) }), 64],
    ['sign message', (n) => ({ ...validSign(), message: 'm'.repeat(n) }), 1024],
    [
      'execute encryptedSeed',
      (n) => ({ ...validExecute(), encryptedSeed: 'v1.' + 'a'.repeat(n - 5) + '.b' }),
      1024,
    ],
    [
      'sign encryptedSeed',
      (n) => ({ ...validSign(), encryptedSeed: 'v1.' + 'a'.repeat(n - 5) + '.b' }),
      1024,
    ],
    [
      'reveal encryptedSeed',
      (n) => ({ ...validReveal(), encryptedSeed: 'v1.' + 'a'.repeat(n - 5) + '.b' }),
      1024,
    ],
    ['execute accessToken', (n) => ({ ...validExecute(), accessToken: 't'.repeat(n) }), 4096],
    ['sign accessToken', (n) => ({ ...validSign(), accessToken: 't'.repeat(n) }), 4096],
    ['reveal accessToken', (n) => ({ ...validReveal(), accessToken: 't'.repeat(n) }), 4096],
    [
      'calls',
      (n) => ({ ...validExecute(), calls: Array.from({ length: n }, () => validCall) }),
      16,
    ],
    [
      'call value digits',
      (n) => ({ ...validExecute(), calls: [{ ...validCall, value: '9'.repeat(n) }] }),
      78,
    ],
    [
      'call data bytes',
      (n) => ({ ...validExecute(), calls: [{ ...validCall, data: `0x${'ab'.repeat(n)}` }] }),
      4096,
    ],
    ['cancel id', (n) => ({ ...validCancel(), id: 'a'.repeat(n) }), 64],
  ]

  for (const [name, make, limit] of cases) {
    it(`${name}: ${limit} accepted, ${limit + 1} rejected`, () => {
      expect(parseHostToSigner(make(limit))).toEqual(make(limit))
      expect(parseHostToSigner(make(limit + 1))).toBeNull()
    })
  }

  it('rejects empty strings and an empty calls array', () => {
    expect(parseHostToSigner({ ...validCreate(), label: '' })).toBeNull()
    expect(parseHostToSigner(challenge({ message: '' }))).toBeNull()
    expect(parseHostToSigner(challenge({ nonce: '' }))).toBeNull()
    expect(parseHostToSigner({ ...validSign(), message: '' })).toBeNull()
    expect(parseHostToSigner({ ...validExecute(), calls: [] })).toBeNull()
    expect(parseHostToSigner({ ...validExecute(), accessToken: '' })).toBeNull()
    expect(parseHostToSigner({ ...validExecute(), encryptedSeed: '' })).toBeNull()
  })
})

describe('parseHostToSigner rejections', () => {
  it('rejects v other than 1', () => {
    for (const make of [validCreate, validExecute, validSign, validReveal, validCancel]) {
      expect(parseHostToSigner({ ...make(), v: 2 })).toBeNull()
      expect(parseHostToSigner({ ...make(), v: '1' })).toBeNull()
      expect(parseHostToSigner({ ...make(), v: 0 })).toBeNull()
      expect(parseHostToSigner(without(make(), ['v']))).toBeNull()
      expect(parseHostToSignerWithId({ ...make(), v: 2 })).toBeNull()
    }
  })

  it('rejects an unknown type', () => {
    for (const type of ['sign-message', 'ready', 'rejected', '', 5, null, undefined]) {
      expect(parseHostToSigner({ ...validExecute(), type })).toBeNull()
      expect(parseHostToSignerWithId({ ...validExecute(), type })).toBeNull()
    }
    expect(parseHostToSigner({ v: 1 })).toBeNull()
  })

  it('rejects a non-object', () => {
    for (const data of [null, undefined, 1, 'text', true, [], [validExecute()]]) {
      expect(parseHostToSigner(data)).toBeNull()
      expect(parseHostToSignerWithId(data)).toBeNull()
    }
  })

  it('rejects extra fields on every host message', () => {
    for (const make of [validCreate, validExecute, validSign, validReveal, validCancel]) {
      expect(parseHostToSigner({ ...make(), extra: 'x' })).toBeNull()
    }
    expect(
      parseHostToSigner({ ...validCreate(), challenge: { message: 'm', nonce: 'n', more: 1 } })
    ).toBeNull()
    expect(
      parseHostToSigner({ ...validExecute(), calls: [{ ...validCall, label: 'Send' }] })
    ).toBeNull()
    expect(parseHostToSigner({ ...validCancel(), accessToken: 'x' })).toBeNull()
  })

  it('rejects a bad address', () => {
    const bad = ['0x123', ADDRESS.slice(2), `${ADDRESS}00`, `0x${'g'.repeat(40)}`, `${ADDRESS}\n`, 5]
    for (const to of bad) {
      expect(parseHostToSigner({ ...validExecute(), calls: [{ ...validCall, to }] })).toBeNull()
      for (const [, make] of requests) {
        expect(parseHostToSigner({ ...make(), expectedAddress: to })).toBeNull()
      }
    }
  })

  it('rejects a value with a sign, decimals or a prefix', () => {
    for (const value of ['-1', '+1', '1.5', '', '0x10', ' 1', '1e3', '1\n', 1]) {
      expect(
        parseHostToSigner({ ...validExecute(), calls: [{ ...validCall, value }] })
      ).toBeNull()
    }
  })

  it('rejects odd-length, malformed or non-string data', () => {
    for (const data of ['0xabc', 'abcd', '0xzz', '', '0xab\n', 7]) {
      expect(
        parseHostToSigner({ ...validExecute(), calls: [{ ...validCall, data }] })
      ).toBeNull()
    }
  })

  it('rejects non-array calls and non-object calls', () => {
    expect(parseHostToSigner({ ...validExecute(), calls: 'x' })).toBeNull()
    expect(parseHostToSigner({ ...validExecute(), calls: {} })).toBeNull()
    expect(parseHostToSigner({ ...validExecute(), calls: [null] })).toBeNull()
    expect(parseHostToSigner({ ...validExecute(), calls: [[]] })).toBeNull()
  })

  it('rejects ids with other characters or types', () => {
    for (const id of ['', 'a b', 'a.b', 'a/b', 'é', 'a\n', 1, null, {}, ['a']]) {
      for (const [, make] of requests) {
        expect(parseHostToSigner({ ...make(), id })).toBeNull()
      }
    }
  })

  it('rejects non-string optional fields', () => {
    for (const [, make] of requests) {
      expect(parseHostToSigner({ ...make(), accessToken: 5 })).toBeNull()
      expect(parseHostToSigner({ ...make(), encryptedSeed: 5 })).toBeNull()
      expect(parseHostToSigner({ ...make(), encryptedSeed: null })).toBeNull()
    }
  })

  it('rejects a missing required key on every host message', () => {
    const paths: [Message, string[]][] = [
      ...['v', 'type', 'id', 'calls', 'expectedAddress'].map((key): [Message, string[]] => [validExecute(), [key]]),
      ...['to', 'value', 'data'].map((key): [Message, string[]] => [validExecute(), ['calls', '0', key]]),
      ...['v', 'type', 'id', 'message', 'expectedAddress'].map((key): [Message, string[]] => [validSign(), [key]]),
      ...['v', 'type', 'id', 'expectedAddress'].map((key): [Message, string[]] => [validReveal(), [key]]),
      ...['v', 'type', 'label', 'challenge'].map((key): [Message, string[]] => [validCreate(), [key]]),
      [validCreate(), ['challenge', 'message']],
      [validCreate(), ['challenge', 'nonce']],
    ]
    for (const [message, path] of paths) {
      expect(parseHostToSigner(without(message, path))).toBeNull()
    }
  })
})

describe('cancel-request', () => {
  it('without an id means the host closed the dialog', () => {
    expect(parseHostToSigner({ v: 1, type: 'cancel-request' })).toEqual({
      v: 1,
      type: 'cancel-request',
    })
    expect(parseHostToSigner({ v: 1, type: 'cancel-request' })).not.toHaveProperty('id')
  })

  it('never reads a bad id as the wipe-everything form', () => {
    for (const id of ['', 'a b', 'a'.repeat(65), 'é', 'a\n', 5, null, {}]) {
      expect(parseHostToSigner({ ...validCancel(), id })).toBeNull()
      expect(parseHostToSignerWithId({ ...validCancel(), id })).toBeNull()
    }
  })

  it('is not a signer-to-host message', () => {
    expect(parseSignerToHost(validCancel())).toBeNull()
  })
})

describe('parseHostToSignerWithId', () => {
  it.each(requests)('returns the id when %s has one bad field', (_type, make) => {
    const id = make().id as string
    expect(parseHostToSignerWithId({ ...make(), expectedAddress: '0x1' })).toEqual({ invalidId: id })
    expect(parseHostToSignerWithId({ ...make(), accessToken: '' })).toEqual({ invalidId: id })
    expect(parseHostToSignerWithId({ ...make(), extra: 1 })).toEqual({ invalidId: id })
    expect(parseHostToSignerWithId({ ...make(), encryptedSeed: 'x'.repeat(1025) })).toEqual({
      invalidId: id,
    })
  })

  it('returns the id for an execute-request with bad calls and a sign-message-request with a bad message', () => {
    expect(parseHostToSignerWithId({ ...validExecute(), calls: [] })).toEqual({ invalidId: 'req_1-A' })
    expect(
      parseHostToSignerWithId({
        ...validExecute(),
        calls: Array.from({ length: 17 }, () => validCall),
      })
    ).toEqual({ invalidId: 'req_1-A' })
    expect(parseHostToSignerWithId(without(validExecute(), ['calls']))).toEqual({ invalidId: 'req_1-A' })
    expect(parseHostToSignerWithId({ ...validSign(), message: '' })).toEqual({ invalidId: 'req_2' })
  })

  it('returns null when the id is not readable', () => {
    for (const [, make] of requests) {
      expect(parseHostToSignerWithId({ ...make(), id: 'a b' })).toBeNull()
      expect(parseHostToSignerWithId({ ...make(), id: 5 })).toBeNull()
      expect(parseHostToSignerWithId(without(make(), ['id']))).toBeNull()
    }
  })

  it('returns null for an invalid create-context or cancel-request (no id to answer)', () => {
    expect(parseHostToSignerWithId({ ...validCreate(), label: '' })).toBeNull()
    expect(parseHostToSignerWithId({ ...validCancel(), extra: 1 })).toBeNull()
  })

  it('returns null for non-objects', () => {
    expect(parseHostToSignerWithId('x')).toBeNull()
    expect(parseHostToSignerWithId(null)).toBeNull()
  })
})

const validSignerMessages: Record<string, Message> = {
  ready: { v: 1, type: 'ready', supported: true, chainId: 11155111, canExecute: true },
  'wallet-created': {
    v: 1,
    type: 'wallet-created',
    safeAddress: ADDRESS,
    ownerAddress: OTHER,
    ownerSignature: SIGNATURE,
    nonce: 'n',
    encryptedSeed: SEED,
  },
  'execute-sent': { v: 1, type: 'execute-sent', id: 'req_1', userOpHash: HASH },
  'execute-status': {
    v: 1,
    type: 'execute-status',
    id: 'req_1',
    status: 'confirmed',
    txHash: HASH,
  },
  'message-signed': {
    v: 1,
    type: 'message-signed',
    id: 'req_2',
    signature: SIGNATURE,
    ownerAddress: OTHER,
    safeAddress: ADDRESS,
  },
  revealed: { v: 1, type: 'revealed', id: 'req_3' },
  rejected: { v: 1, type: 'rejected', id: 'req_1', code: 'failed', reason: 'x' },
}

describe('parseSignerToHost', () => {
  it('accepts every message type', () => {
    const messages: Message[] = [
      ...Object.values(validSignerMessages),
      { v: 1, type: 'ready', supported: false, reason: 'no-prf', chainId: 1, canExecute: false },
      { v: 1, type: 'execute-status', id: 'req_1', status: 'timeout' },
      { v: 1, type: 'rejected', code: 'cancelled', reason: 'user' },
    ]
    for (const message of messages) {
      expect(parseSignerToHost(message)).toEqual(message)
    }
  })

  it('accepts every rejected code', () => {
    for (const code of [
      'cancelled',
      'denied-by-policy',
      'wrong-wallet',
      'invalid-request',
      'unsupported',
      'seed-unavailable',
      'failed',
    ]) {
      const message = { v: 1, type: 'rejected', code, reason: 'x' }
      expect(parseSignerToHost(message)).toEqual(message)
    }
  })

  it('rejects extra fields on every message', () => {
    for (const message of Object.values(validSignerMessages)) {
      expect(parseSignerToHost({ ...message, x: 1 })).toBeNull()
    }
  })

  it('rejects a revealed message that carries anything besides the id', () => {
    expect(parseSignerToHost({ ...validSignerMessages.revealed, words: 'a b c' })).toBeNull()
    expect(parseSignerToHost({ ...validSignerMessages.revealed, mnemonic: 'a b c' })).toBeNull()
  })

  it('caps reason at 200 chars', () => {
    expect(
      parseSignerToHost({ v: 1, type: 'rejected', code: 'failed', reason: 'r'.repeat(500) })
    ).toEqual({ v: 1, type: 'rejected', code: 'failed', reason: 'r'.repeat(200) })
  })

  it('rejects wrong version, unknown type and non-objects', () => {
    expect(parseSignerToHost({ ...validSignerMessages.ready, v: 2 })).toBeNull()
    expect(parseSignerToHost({ v: 1, type: 'nope' })).toBeNull()
    expect(parseSignerToHost({ ...validSignerMessages.ready, type: 'execute-request' })).toBeNull()
    expect(parseSignerToHost(null)).toBeNull()
    expect(parseSignerToHost('ready')).toBeNull()
    expect(parseSignerToHost([])).toBeNull()
  })
})

describe('parseSignerToHost field checks', () => {
  const bad: [string, string, unknown[]][] = [
    ['ready', 'supported', ['true', 1, null]],
    ['ready', 'canExecute', ['true', 1, null]],
    ['ready', 'chainId', [1.5, Number.NaN, Infinity, 2 ** 53, '1', null, -0.5]],
    ['ready', 'reason', [5, null]],
    ['wallet-created', 'safeAddress', [`${ADDRESS}\n`, '0x1', 5]],
    ['wallet-created', 'ownerAddress', [`${ADDRESS}\n`, '0x1', 5]],
    [
      'wallet-created',
      'ownerSignature',
      ['', '0x', 'ab'.repeat(65), '0xabc', `${SIGNATURE}\n`, '0x' + 'ab'.repeat(1025), 5],
    ],
    ['wallet-created', 'nonce', ['', 'n'.repeat(129), 5]],
    [
      'wallet-created',
      'encryptedSeed',
      [
        '',
        'v2.a.b',
        'v1.a',
        'v1..b',
        'v1.a.b.c',
        'v1.a b.c',
        `${SEED}\n`,
        `v1.${'a'.repeat(512)}.${'b'.repeat(512)}`,
        5,
      ],
    ],
    ['execute-sent', 'userOpHash', ['', '0x1', 'a'.repeat(64), `0x${'a'.repeat(65)}`, `${HASH}\n`, 5]],
    ['execute-sent', 'id', ['', 'a b', 'a'.repeat(65), `req\n`, 5]],
    ['execute-status', 'txHash', ['', '0x1', `0x${'g'.repeat(64)}`, `0x${'a'.repeat(65)}`, `${HASH}\n`, 5]],
    ['execute-status', 'status', ['done', 'pending', '', 5]],
    ['execute-status', 'id', ['', 'a b', 'a'.repeat(65), 5]],
    ['message-signed', 'id', ['', 'a b', 'a'.repeat(65), 5]],
    ['message-signed', 'signature', ['', '0x', 'ab'.repeat(65), `${SIGNATURE}\n`, 5]],
    ['message-signed', 'ownerAddress', ['0x1', `${ADDRESS}\n`, 5]],
    ['message-signed', 'safeAddress', ['0x1', `${ADDRESS}\n`, 5]],
    ['revealed', 'id', ['', 'a b', 'a'.repeat(65), 5, null]],
    ['rejected', 'code', ['oops', '', 5]],
    ['rejected', 'reason', [5, null]],
    ['rejected', 'id', ['', 'a b', 'a'.repeat(65), 5]],
  ]

  for (const [type, field, values] of bad) {
    it(`rejects a bad ${field} in ${type}`, () => {
      for (const value of values) {
        expect(parseSignerToHost({ ...validSignerMessages[type], [field]: value })).toBeNull()
      }
    })
  }

  it('accepts the boundary values', () => {
    expect(
      parseSignerToHost({
        ...validSignerMessages['wallet-created'],
        ownerSignature: '0x' + 'ab'.repeat(1024),
        nonce: 'n'.repeat(128),
        encryptedSeed: `v1.${'a'.repeat(510)}.${'b'.repeat(510)}`,
      })
    ).not.toBeNull()
    expect(
      parseSignerToHost({ ...validSignerMessages['message-signed'], id: 'a'.repeat(64) })
    ).not.toBeNull()
  })

  it('rejects a message missing any required key', () => {
    const required: Record<string, string[]> = {
      ready: ['v', 'type', 'supported', 'chainId', 'canExecute'],
      'wallet-created': ['v', 'type', 'safeAddress', 'ownerAddress', 'ownerSignature', 'nonce', 'encryptedSeed'],
      'execute-sent': ['v', 'type', 'id', 'userOpHash'],
      'execute-status': ['v', 'type', 'id', 'status'],
      'message-signed': ['v', 'type', 'id', 'signature', 'ownerAddress', 'safeAddress'],
      revealed: ['v', 'type', 'id'],
      rejected: ['v', 'type', 'code', 'reason'],
    }
    for (const [type, keys] of Object.entries(required)) {
      for (const key of keys) {
        expect(parseSignerToHost(without(validSignerMessages[type] as Message, [key]))).toBeNull()
      }
    }
  })

  it('accepts every message when its optional keys are absent', () => {
    for (const message of Object.values(validSignerMessages)) {
      expect(parseSignerToHost(message)).toEqual(message)
    }
  })
})

describe('display text rules', () => {
  const forbidden = [
    '\u0000', '\u0001', '\t', '\r', '\n', '\u001f', '\u007f', '‪', '‮', '⁦', '⁩',
  ]
  const allowed = [' ', ' ', '⁥', '⁪', '\u0080', 'é', '😀']
  const withChallenge = (challenge: Message) => ({ ...validCreate(), challenge })

  it('rejects a blank label', () => {
    for (const label of [' ', '   ', ' ', '　']) {
      expect(parseHostToSigner({ ...validCreate(), label })).toBeNull()
    }
  })

  it('rejects control and bidi characters in the label', () => {
    for (const character of forbidden) {
      expect(parseHostToSigner({ ...validCreate(), label: `a${character}b` })).toBeNull()
    }
  })

  it('accepts ordinary text in the label', () => {
    for (const character of allowed) {
      const label = `a${character}b`
      expect(parseHostToSigner({ ...validCreate(), label })).toMatchObject({ label })
    }
    expect(parseHostToSigner({ ...validCreate(), label: ' padded ' })).toMatchObject({ label: ' padded ' })
  })

  it('rejects control and bidi characters in the nonce', () => {
    for (const character of forbidden) {
      expect(
        parseHostToSigner(withChallenge({ message: 'm', nonce: `a${character}b` }))
      ).toBeNull()
    }
  })

  it('rejects control and bidi characters in the challenge message, except a newline', () => {
    for (const character of forbidden.filter((value) => value !== '\n')) {
      expect(
        parseHostToSigner(withChallenge({ message: `a${character}b`, nonce: 'n' }))
      ).toBeNull()
    }
    const message = 'line one\nline two'
    expect(parseHostToSigner(withChallenge({ message, nonce: 'n' }))).toMatchObject({
      challenge: { message },
    })
  })

  it('applies the same rules to the sign-message message', () => {
    for (const character of forbidden.filter((value) => value !== '\n')) {
      expect(parseHostToSigner({ ...validSign(), message: `a${character}b` })).toBeNull()
    }
    expect(parseHostToSigner({ ...validSign(), message: 'one\ntwo' })).toMatchObject({
      message: 'one\ntwo',
    })
    for (const character of allowed) {
      const message = `a${character}b`
      expect(parseHostToSigner({ ...validSign(), message })).toMatchObject({ message })
    }
  })

  it('accepts ordinary text in the challenge', () => {
    for (const character of allowed) {
      const challenge = { message: `a${character}b`, nonce: `n${character}` }
      expect(parseHostToSigner(withChallenge(challenge))).toMatchObject({ challenge })
    }
  })
})
