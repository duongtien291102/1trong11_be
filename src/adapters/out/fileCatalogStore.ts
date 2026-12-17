import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CatalogStore } from '../../application/ports/catalogStore.js'
import {
  filterDoneFacts,
  validateCatalogPayload,
  type CatalogPayload,
  type EndingItem,
} from '../../domain/gameData.js'

export class FileCatalogStore implements CatalogStore {
  private readonly dataDir: string

  constructor(dataDir: string) {
    this.dataDir = dataDir
  }

  async load(): Promise<CatalogPayload> {
    const [countries, crimes, events, micros, sources, rawFacts, endings, policy, ambient, passive, seasonal, monthlyConfig] = await Promise.all([
      this.readJson<unknown[]>('countries.json'),
      this.readJson<unknown[]>('crimes.json'),
      this.readJson<unknown[]>('events.json'),
      this.readJson<unknown[]>('micro_events.json'),
      this.readJson<unknown[]>('sources.json'),
      this.readJson<unknown[]>('facts.json'),
      this.readJson<EndingItem[]>('endings.json'),
      this.readJson<Record<string, unknown>>('config/npc-policy.json'),
      this.readJson<{events:unknown[]}>('ambient_events.json'),
      this.readJson<{riskEvents:unknown[]; benefitEvents:unknown[]}>('passive_events.json'),
      this.readJson<{events:unknown[]}>('seasonal_events.json'),
      this.readJson<Record<string,unknown>>('config/event-engine.json'),
    ])
    const payload: CatalogPayload = {
      version: '2.4-draft',
      countries,
      crimes,
      events,
      micros,
      ambient:ambient.events,
      passive:[...passive.riskEvents,...passive.benefitEvents],
      seasonal:seasonal.events,
      monthlyConfig,
      sources,
      facts: filterDoneFacts(rawFacts),
      endings,
      policy,
    }
    validateCatalogPayload(payload)
    return payload
  }

  private async readJson<T>(relativePath: string): Promise<T> {
    const content = await readFile(join(this.dataDir, relativePath), 'utf8')
    return JSON.parse(content) as T
  }
}
