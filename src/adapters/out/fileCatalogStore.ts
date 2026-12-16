import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CatalogStore } from '../../application/ports/catalogStore.js'
import type { CatalogPayload } from '../../domain/gameData.js'

export class FileCatalogStore implements CatalogStore {
  private readonly dataDir: string

  constructor(dataDir: string) {
    this.dataDir = dataDir
  }

  async load(): Promise<CatalogPayload> {
    const [countries, crimes, events, micros, sources, policy] = await Promise.all([
      this.readJson<unknown[]>('countries.json'),
      this.readJson<unknown[]>('crimes.json'),
      this.readJson<unknown[]>('events.json'),
      this.readJson<unknown[]>('micro_events.json'),
      this.readJson<unknown[]>('sources.json'),
      this.readJson<Record<string, unknown>>('config/npc-policy.json'),
    ])
    return {
      version: '2.3',
      countries,
      crimes,
      events,
      micros,
      sources,
      policy,
    }
  }

  private async readJson<T>(relativePath: string): Promise<T> {
    const content = await readFile(join(this.dataDir, relativePath), 'utf8')
    return JSON.parse(content) as T
  }
}
