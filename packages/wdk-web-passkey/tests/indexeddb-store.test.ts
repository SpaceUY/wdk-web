import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  InvalidSeedFormatError,
  createIndexedDbSeedStore,
} from '../src/index.js'

const ENCRYPTED =
  'v1.AQIDBAUGBwgJCgsM.EvjBVYlGXOUC-sRrt198NNAU9NNoDCgQU4SaGQU4AXHNfIB-zY5AWjmwycC8qGlEtqEvFt1ucHDGtS1uTXgr0On3BJW-AzLdjqWoHKHMuqCTFM8tAncb3g'
const ADDRESS = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'

// jsdom has no IndexedDB and no fake is installed in this workspace, so the tests run against the
// small in-memory stand-in below. It follows the IndexedDB event order the store relies on:
// open → upgradeneeded (new database only) → success; requests resolve before the transaction
// completes; a readonly transaction refuses writes; values are stored as structured clones.
type Handler = (() => void) | null

class FakeRequest<T> {
  result = undefined as T
  error: DOMException | null = null
  onsuccess: Handler = null
  onerror: Handler = null
  onupgradeneeded: Handler = null
}

type Records = Map<string, unknown>
type Database = { version: number; stores: Map<string, Records> }

class FakeTransaction {
  oncomplete: Handler = null
  onerror: Handler = null
  onabort: Handler = null
  error: DOMException | null = null
  private readonly queue: (() => void)[] = []

  constructor(
    private readonly records: Records,
    private readonly mode: IDBTransactionMode
  ) {
    // Like IndexedDB, the transaction stays active while callers that awaited a request (a
    // microtask away) place the next one, and completes once nothing is pending.
    setTimeout(async () => {
      while (this.queue.length > 0) {
        this.queue.shift()?.()
        for (let tick = 0; tick < 10; tick++) await Promise.resolve()
      }
      this.oncomplete?.()
    })
  }

  objectStore() {
    const request = <T>(run: () => T) => {
      const req = new FakeRequest<T>()
      this.queue.push(() => {
        req.result = run()
        req.onsuccess?.()
      })
      return req
    }
    const write = () => {
      if (this.mode !== 'readwrite')
        throw new DOMException('read only', 'ReadOnlyError')
    }
    const records = this.records
    return {
      get: (key: string) => request(() => structuredClone(records.get(key))),
      getAll: () =>
        request(() => [...records.values()].map((v) => structuredClone(v))),
      getAllKeys: () => request(() => [...records.keys()]),
      put: (value: unknown, key: string) => {
        write()
        return request(() => {
          records.set(key, structuredClone(value))
          return key
        })
      },
      delete: (key: string) => {
        write()
        return request(() => {
          records.delete(key)
          return undefined
        })
      },
    }
  }
}

class FakeIndexedDb {
  readonly databases = new Map<string, Database>()
  openConnections = 0

  open(name: string, version = 1) {
    const request = new FakeRequest<unknown>()
    setTimeout(() => {
      let database = this.databases.get(name)
      const upgrade = !database || database.version < version
      if (!database) {
        database = { version, stores: new Map() }
        this.databases.set(name, database)
      }
      database.version = Math.max(database.version, version)
      const stores = database.stores
      this.openConnections++
      request.result = {
        createObjectStore: (store: string) => stores.set(store, new Map()),
        transaction: (store: string, mode: IDBTransactionMode = 'readonly') => {
          const records = stores.get(store)
          if (!records) throw new DOMException(store, 'NotFoundError')
          return new FakeTransaction(records, mode)
        },
        close: () => {
          this.openConnections--
        },
      }
      if (upgrade) request.onupgradeneeded?.()
      request.onsuccess?.()
    })
    return request
  }
}

let fake: FakeIndexedDb
let counter = 0
const freshStore = () =>
  createIndexedDbSeedStore({ dbName: `test-db-${counter++}` })

beforeEach(() => {
  fake = new FakeIndexedDb()
  vi.stubGlobal('indexedDB', fake)
})

afterEach(() => {
  expect(fake.openConnections).toBe(0)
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
    await expect(store.get(ADDRESS.toUpperCase())).resolves.toBe(ENCRYPTED)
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
    await store.delete(ADDRESS.toUpperCase())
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

  it('uses its default database name', async () => {
    await createIndexedDbSeedStore().put(ADDRESS, ENCRYPTED)
    expect([...fake.databases.keys()]).toEqual(['wdk-web-secure-storage'])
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
})
