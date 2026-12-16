import {
  isValidSaveId,
  isValidSaveToken,
  MAX_SAVE_BYTES,
  validateSavePayload,
  type CatalogPayload,
} from '../domain/gameData.js'
import type { CatalogStore } from './ports/catalogStore.js'
import type { SaveStore } from './ports/saveStore.js'
import type { TokenHasher } from './ports/tokenHasher.js'

export type SaveReadResult =
  | { status: 'ok'; data: string }
  | { status: 'invalid_id' }
  | { status: 'forbidden' }
  | { status: 'not_found' }

export type SaveWriteResult =
  | { status: 'ok'; id: string }
  | { status: 'invalid_id' }
  | { status: 'forbidden' }
  | { status: 'too_large' }
  | { status: 'invalid_payload' }

interface StoredEnvelope {
  tokenHash: string
  payload: Record<string, unknown>
}

function parseEnvelope(raw: string): { tokenHash?: string; payloadJson: string } {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredEnvelope>
    if (parsed && typeof parsed.tokenHash === 'string' && parsed.payload && typeof parsed.payload === 'object') {
      return { tokenHash: parsed.tokenHash, payloadJson: JSON.stringify(parsed.payload) }
    }
  } catch {
    // Fallback to plain JSON string
  }
  return { payloadJson: raw }
}

export class GameApiService {
  private cachedCatalog: CatalogPayload | null = null
  private readonly catalogStore: CatalogStore
  private readonly saveStore: SaveStore
  private readonly tokenHasher?: TokenHasher

  constructor(catalogStore: CatalogStore, saveStore: SaveStore, tokenHasher?: TokenHasher) {
    this.catalogStore = catalogStore
    this.saveStore = saveStore
    this.tokenHasher = tokenHasher
  }

  async getCatalog(): Promise<CatalogPayload> {
    if (!this.cachedCatalog) {
      this.cachedCatalog = await this.catalogStore.load()
    }
    return this.cachedCatalog
  }

  private matches(expectedHash: string, providedToken?: string): boolean {
    if (!this.tokenHasher || !providedToken || !isValidSaveToken(providedToken)) return false
    return this.tokenHasher.verify(expectedHash, providedToken)
  }

  async getSave(id: string, token?: string): Promise<SaveReadResult> {
    if (!isValidSaveId(id)) return { status: 'invalid_id' }
    const raw = await this.saveStore.get(id)
    if (raw === null) return { status: 'not_found' }

    const { tokenHash, payloadJson } = parseEnvelope(raw)
    if (tokenHash && !this.matches(tokenHash, token)) {
      return { status: 'forbidden' }
    }
    return { status: 'ok', data: payloadJson }
  }

  async putSave(id: string, rawBody: string, token?: string): Promise<SaveWriteResult> {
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

    const existingRaw = await this.saveStore.get(id)
    if (existingRaw !== null) {
      const { tokenHash } = parseEnvelope(existingRaw)
      if (tokenHash && !this.matches(tokenHash, token)) {
        return { status: 'forbidden' }
      }
    }

    const validToken = this.tokenHasher && token && isValidSaveToken(token) ? token : undefined
    const toStore = validToken && this.tokenHasher
      ? JSON.stringify({ tokenHash: this.tokenHasher.hash(validToken), payload: parsed })
      : JSON.stringify(parsed)

    await this.saveStore.put(id, toStore)
    return { status: 'ok', id }
  }
}
