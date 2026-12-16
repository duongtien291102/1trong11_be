import type { CatalogPayload } from '../../domain/gameData.js'

export interface CatalogStore {
  load(): Promise<CatalogPayload>
}
