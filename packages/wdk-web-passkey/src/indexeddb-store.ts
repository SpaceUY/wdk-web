import { InvalidSeedFormatError } from './errors.js'

export type EncryptedSeedStore = {
  get(safeAddress: string): Promise<string | null>
  put(safeAddress: string, encryptedSeed: string): Promise<void>
  delete(safeAddress: string): Promise<void>
}

const DEFAULT_DB_NAME = 'wdk-web-passkey'
const STORE_NAME = 'encrypted-seeds'
const DB_VERSION = 1
const MAX_ENCRYPTED_LENGTH = 1024
const ENCRYPTED_PATTERN = /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/

/** The store key for an address. Anything else is refused before IndexedDB is opened. */
function keyOf(safeAddress: string): string {
  if (typeof safeAddress !== 'string' || !ADDRESS_PATTERN.test(safeAddress)) {
    throw new TypeError('Invalid Safe address')
  }
  return safeAddress.toLowerCase()
}

function openDatabase(dbName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, DB_VERSION)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function run<T>(
  dbName: string,
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDatabase(dbName)
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode)
      const request = operation(transaction.objectStore(STORE_NAME))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

export function createIndexedDbSeedStore(input?: {
  dbName?: string
}): EncryptedSeedStore {
  const dbName = input?.dbName ?? DEFAULT_DB_NAME
  return {
    async get(safeAddress) {
      const key = keyOf(safeAddress)
      const value = await run<unknown>(dbName, 'readonly', (store) =>
        store.get(key)
      )
      return typeof value === 'string' ? value : null
    },
    async put(safeAddress, encryptedSeed) {
      const key = keyOf(safeAddress)
      if (
        encryptedSeed.length > MAX_ENCRYPTED_LENGTH ||
        !ENCRYPTED_PATTERN.test(encryptedSeed)
      ) {
        throw new InvalidSeedFormatError()
      }
      await run(dbName, 'readwrite', (store) =>
        store.put(encryptedSeed, key)
      )
    },
    async delete(safeAddress) {
      const key = keyOf(safeAddress)
      await run(dbName, 'readwrite', (store) => store.delete(key))
    },
  }
}
