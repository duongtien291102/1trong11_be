import {
  isValidSaveId,
  MAX_SAVE_BYTES,
  validateSavePayload,
  type CatalogPayload,
} from '../domain/gameData.js'
import type { CatalogStore } from './ports/catalogStore.js'
import type { SaveStore } from './ports/saveStore.js'

export type SaveReadResult =
  | { status: 'ok'; data: string }
  | { status: 'invalid_id' }
  | { status: 'not_found' }

export type SaveWriteResult =
  | { status: 'ok'; id: string }
  | { status: 'invalid_id' }
  | { status: 'too_large' }
  | { status: 'invalid_payload' }

export class GameApiService {
  private cachedCatalog: CatalogPayload | null = null
  private readonly catalogStore: CatalogStore
  private readonly saveStore: SaveStore

  constructor(catalogStore: CatalogStore, saveStore: SaveStore) {
    this.catalogStore = catalogStore
    this.saveStore = saveStore
  }

  async getCatalog(): Promise<CatalogPayload> {
    if (!this.cachedCatalog) {
      this.cachedCatalog = await this.catalogStore.load()
    }
    return this.cachedCatalog
  }

  async getSave(id: string): Promise<SaveReadResult> {
    if (!isValidSaveId(id)) return { status: 'invalid_id' }
    const data = await this.saveStore.get(id)
    if (data === null) return { status: 'not_found' }
    return { status: 'ok', data }
  }

  async putSave(id: string, rawBody: string): Promise<SaveWriteResult> {
    if (!isValidSaveId(id)) return { status: 'invalid_id' }
    if (Buffer.byteLength(rawBody, 'utf8') > MAX_SAVE_BYTES) {
      return { status: 'too_large' }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(rawBody)
    } catch {
      return { status: 'invalid_payload' }
    }
    if (!validateSavePayload(parsed)) {
      return { status: 'invalid_payload' }
    }
    await this.saveStore.put(id, JSON.stringify(parsed))
    return { status: 'ok', id }
  }
}
