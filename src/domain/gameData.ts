export interface CatalogPayload {
  version: '2.3'
  countries: unknown[]
  crimes: unknown[]
  events: unknown[]
  micros: unknown[]
  sources: unknown[]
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

export function validateSavePayload(raw: unknown): raw is Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const record = raw as Record<string, unknown>
  if (record.version !== '2.3') return false
  if (!record.player || typeof record.player !== 'object' || Array.isArray(record.player)) return false
  if (!Array.isArray(record.npcs) || record.npcs.length !== 3) return false
  return true
}
