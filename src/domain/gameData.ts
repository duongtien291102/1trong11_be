export interface FactItem {
  id: string
  countryId: 'US' | 'VN' | 'SV' | 'NO'
  category: 'POPULATION' | 'PRISON_LIFE' | 'REINTEGRATION' | 'LEGAL'
  text: string
  referenceDate: string
  status: string
  sourceIds: string[]
  displaySlot: string
  collectionStatus: 'DONE'
}

export interface EndingItem {
  id: string
  title: string
  variants: string[]
  summary: string
}

export interface CatalogPayload {
  version: '2.4'
  countries: unknown[]
  crimes: unknown[]
  events: unknown[]
  micros: unknown[]
  ambient: unknown[]
  passive: unknown[]
  seasonal: unknown[]
  monthlyConfig: Record<string, unknown>
  sources: unknown[]
  facts: FactItem[]
  endings: EndingItem[]
  policy: Record<string, unknown>
}

export const MAX_SAVE_BYTES = 64 * 1024

const SAVE_ID_PATTERN = /^[a-zA-Z0-9_-]{4,64}$/
const SAVE_TOKEN_PATTERN = /^[a-zA-Z0-9_-]{16,128}$/

export function isValidSaveId(id: string): boolean {
  return SAVE_ID_PATTERN.test(id)
}

export function isValidSaveToken(token: string): boolean {
  return SAVE_TOKEN_PATTERN.test(token)
}

export function filterDoneFacts(rawFacts: unknown[]): FactItem[] {
  return rawFacts.filter((item): item is FactItem => {
    if (!item || typeof item !== 'object') return false
    const record = item as Record<string, unknown>
    return record.collectionStatus === 'DONE'
  })
}

export function validateCatalogPayload(payload: CatalogPayload): void {
  if (payload.countries.length !== 4) throw new Error('Invalid countries count')
  if (payload.crimes.length !== 30) throw new Error('Invalid crimes count')
  if (payload.events.length !== 270) throw new Error('Invalid events count')
  for (const ev of payload.events) {
    if (!ev || typeof ev !== 'object' || !Array.isArray((ev as Record<string, unknown>).tags)) {
      throw new Error('Event missing tags array')
    }
  }
  if (payload.micros.length !== 80 || payload.ambient.length !== 80 || payload.passive.length !== 32 || payload.seasonal.length !== 16) throw new Error('Invalid monthly event counts')
  if (payload.sources.length !== 18) throw new Error('Invalid sources count')
  if (payload.facts.length === 0 || payload.facts.some(f => f.collectionStatus !== 'DONE')) {
    throw new Error('Invalid facts payload')
  }
  if (payload.endings.length !== 6) throw new Error('Invalid endings count')
  if (!payload.policy || typeof payload.policy !== 'object') throw new Error('Invalid policy')
}

export function validateSavePayload(raw: unknown): raw is Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const record = raw as Record<string, unknown>
  if (record.version !== '2.4' && record.version !== '2.4-draft' && record.version !== '2.3') return false
  if (!record.player || typeof record.player !== 'object' || Array.isArray(record.player)) return false
  if (!Array.isArray(record.npcs) || record.npcs.length !== 3) return false
  return true
}
