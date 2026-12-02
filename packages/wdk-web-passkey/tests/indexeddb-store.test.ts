import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  InvalidSeedFormatError,
  createIndexedDbSeedStore,
} from '../src/index.js'

const ENCRYPTED =
  'v1.AQIDBAUGBwgJCgsM.EvjBVYlGXOUC-sRrt198NNAU9NNoDCgQU4SaGQU4AXHNfIB-zY5AWjmwycC8qGlEtqEvFt1ucHDGtS1uTXgr0On3BJW-AzLdjqWoHKHMuqCTFM8tAncb3g'
const ADDRESS = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'

// Same address with every hex digit upper-cased; the `0x` prefix stays lowercase.
const ADDRESS_UPPER = `0x${ADDRESS.slice(2).toUpperCase()}`

let counter = 0
const freshStore = () =>
  createIndexedDbSeedStore({ dbName: `test-db-${counter++}` })

// jsdom has no IndexedDB: every test gets a fresh, empty fake-indexeddb factory.
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
})

// Deleting each database is blocked while a connection is still open, so this also checks that the
// store closes every connection it opens.
afterEach(async () => {
  for (const { name } of await indexedDB.databases()) {
    if (!name) continue
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
      request.onblocked = () =>
        reject(new Error(`database ${name} still has an open connection`))
    })
  }
  vi.unstubAllGlobals()
})

function openRaw(dbName: string): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function settle<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

describe('createIndexedDbSeedStore', () => {
  it('put then get returns the string', async () => {
    const store = freshStore()
    await store.put(ADDRESS, ENCRYPTED)
    await expect(store.get(ADDRESS)).resolves.toBe(ENCRYPTED)
  })

  it('keys are case-insensitive', async () => {
    const store = freshStore()
    await store.put(ADDRESS, ENCRYPTED)
    await expect(store.get(ADDRESS.toLowerCase())).resolves.toBe(ENCRYPTED)
    await expect(store.get(ADDRESS_UPPER)).resolves.toBe(ENCRYPTED)
  })

  it('put replaces the previous value', async () => {
    const store = freshStore()
    const [, iv, body] = ENCRYPTED.split('.')
    const other = `v1.${iv}.${body?.slice(1)}`
    await store.put(ADDRESS, ENCRYPTED)
    await store.put(ADDRESS.toLowerCase(), other)
    await expect(store.get(ADDRESS)).resolves.toBe(other)
  })

  it('delete removes it, whatever the address case', async () => {
    const store = freshStore()
    await store.put(ADDRESS, ENCRYPTED)
    await store.delete(ADDRESS_UPPER)
    await expect(store.get(ADDRESS)).resolves.toBeNull()
  })

  it('delete of an unknown address resolves', async () => {
    await expect(freshStore().delete(ADDRESS)).resolves.toBeUndefined()
  })

  it('get on an unknown address returns null', async () => {
    await expect(freshStore().get(ADDRESS)).resolves.toBeNull()
  })

  it('put rejects a malformed string', async () => {
    const store = freshStore()
    await expect(store.put(ADDRESS, 'not a seed')).rejects.toBeInstanceOf(
      InvalidSeedFormatError
    )
    await expect(
      store.put(ADDRESS, `v2.${ENCRYPTED.slice(3)}`)
    ).rejects.toBeInstanceOf(InvalidSeedFormatError)
    await expect(
      store.put(ADDRESS, `v1.AQID.${'A'.repeat(1100)}`)
    ).rejects.toBeInstanceOf(InvalidSeedFormatError)
    await expect(store.get(ADDRESS)).resolves.toBeNull()
  })

  it('a value survives closing and reopening the store with the same dbName', async () => {
    const dbName = `test-db-${counter++}`
    await createIndexedDbSeedStore({ dbName }).put(ADDRESS, ENCRYPTED)
    const reopened = createIndexedDbSeedStore({ dbName })
    await expect(reopened.get(ADDRESS)).resolves.toBe(ENCRYPTED)
    await expect(
      createIndexedDbSeedStore({ dbName: `test-db-${counter++}` }).get(ADDRESS)
    ).resolves.toBeNull()
  })

  it('uses its default database name', async () => {
    await createIndexedDbSeedStore().put(ADDRESS, ENCRYPTED)
    const names = (await indexedDB.databases()).map(({ name }) => name)
    expect(names).toEqual(['wdk-web-passkey'])
  })

  it('stores only the encrypted string under the lowercase address', async () => {
    const dbName = `test-db-${counter++}`
    await createIndexedDbSeedStore({ dbName }).put(ADDRESS, ENCRYPTED)
    const db = await openRaw(dbName)
    const store = db
      .transaction('encrypted-seeds', 'readonly')
      .objectStore('encrypted-seeds')
    const keys = await settle(store.getAllKeys())
    const values = await settle(store.getAll())
    db.close()
    expect(keys).toEqual([ADDRESS.toLowerCase()])
    expect(values).toEqual([ENCRYPTED])
  })

  it('ignores a non-string value found under the address', async () => {
    const dbName = `test-db-${counter++}`
    const store = createIndexedDbSeedStore({ dbName })
    await store.put(ADDRESS, ENCRYPTED)
    const db = await openRaw(dbName)
    await settle(
      db
        .transaction('encrypted-seeds', 'readwrite')
        .objectStore('encrypted-seeds')
        .put({ seed: ENCRYPTED }, ADDRESS.toLowerCase())
    )
    db.close()
    await expect(store.get(ADDRESS)).resolves.toBeNull()
  })

  describe('refuses a key that is not an address, before opening IndexedDB', () => {
    const invalid: [string, string][] = [
      ['empty', ''],
      ['no prefix', ADDRESS.slice(2)],
      ['uppercase prefix', `0X${ADDRESS.slice(2)}`],
      ['leading space', ` ${ADDRESS}`],
      ['trailing space', `${ADDRESS} `],
      ['too short', ADDRESS.slice(0, -1)],
      ['too long', `${ADDRESS}0`],
      ['non-hex digit', `${ADDRESS.slice(0, -1)}g`],
      ['oversized', `0x${'a'.repeat(1_000_000)}`],
    ]

    it.each(invalid)('%s', async (_label, key) => {
      const open = vi.spyOn(indexedDB, 'open')
      const store = freshStore()
      const attempts: [string, Promise<unknown>][] = [
        ['get', store.get(key)],
        ['put', store.put(key, ENCRYPTED)],
        ['delete', store.delete(key)],
      ]
      for (const [, attempt] of attempts) {
        const error = await attempt.catch((caught: unknown) => caught)
        expect(error).toBeInstanceOf(TypeError)
        expect((error as Error).message).toBe('Invalid Safe address')
      }
      expect(open).not.toHaveBeenCalled()
      await expect(indexedDB.databases()).resolves.toEqual([])
    })

    it('rejects a key that is not a string', async () => {
      const open = vi.spyOn(indexedDB, 'open')
      const store = freshStore()
      await expect(
        store.get(undefined as unknown as string)
      ).rejects.toBeInstanceOf(TypeError)
      expect(open).not.toHaveBeenCalled()
    })
  })
})
