import {
  MpError,
} from '../../application/multiplayerService.js'
import type {
  AddMpPlayerInput,
  CreateMpRoomInput,
  MultiplayerStore,
  UpdateMpPlayerPatch,
  StoryWrite,
  UpdateMpRoomPatch,
} from '../../application/ports/multiplayerStore.js'
import {
  QUICK_CHAT_PRESETS,
  toHealthBand,
  type MpCountryId,
  type MpMessage,
  type MpPlayerRecord,
  type MpPlayerStatus,
  type MpPrivateState,
  type MpRoom,
  type MpRoomStatus,
  type MpSpeed,
  type MpStance,
  type MpStats,
  type MpVotekick,
  type QuickChatCode,
} from '../../domain/multiplayer.js'

export interface SupabaseStoreConfig {
  url: string
  secretKey: string
  fetchImpl?: typeof fetch
}

interface RoomRow {
  id: string
  room_code: string
  seed: string
  country_id: MpCountryId
  crime_id: string
  sentence_total: number
  initial_stats: MpStats
  family_support: number
  host_player_id: string | null
  current_month: number
  status: MpRoomStatus
  max_players: number
  shared_speed: MpSpeed
  shared_speed_updated_by: string | null
  shared_speed_updated_at: string | null
  current_turn_started_at: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
}

interface PlayerRow {
  id: string
  room_id: string
  display_name: string
  player_token_hash: string
  current_month: number
  status: MpPlayerStatus
  respect: number
  gang_tier: number
  solitary_months: number
  intended_stance: MpStance | null
  committed_stance: MpStance | null
  committed_at: string | null
  private_state: MpPrivateState
  game_state?: unknown | null
  final_stats: MpStats | null
  is_online: boolean
  last_seen_at: string
  kicked_at: string | null
  kicked_by: string[] | null
  joined_at: string
  updated_at: string
}

interface MessageRow {
  id: string
  room_id: string
  player_id: string
  preset_code: QuickChatCode
  created_at: string
}

interface VotekickRow {
  id: string
  room_id: string
  target_player_id: string
  voter_id: string
  result: 'pending' | 'passed' | 'failed'
  created_at: string
}

function mapRoom(row: RoomRow): MpRoom {
  return {
    id: row.id,
    roomCode: row.room_code,
    seed: row.seed,
    countryId: row.country_id,
    crimeId: row.crime_id,
    sentenceTotal: row.sentence_total,
    initialStats: row.initial_stats,
    familySupport: row.family_support,
    hostPlayerId: row.host_player_id,
    currentMonth: row.current_month,
    status: row.status,
    maxPlayers: row.max_players,
    sharedSpeed: row.shared_speed,
    sharedSpeedUpdatedBy: row.shared_speed_updated_by,
    sharedSpeedUpdatedAt: row.shared_speed_updated_at,
    currentTurnStartedAt: row.current_turn_started_at,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  }
}

function mapPlayer(row: PlayerRow): MpPlayerRecord {
  return {
    id: row.id,
    roomId: row.room_id,
    displayName: row.display_name,
    playerTokenHash: row.player_token_hash,
    currentMonth: row.current_month,
    status: row.status,
    respect: row.respect,
    gangTier: row.gang_tier,
    solitaryMonths: row.solitary_months,
    intendedStance: row.intended_stance,
    committedStance: row.committed_stance,
    committedAt: row.committed_at,
    privateState: row.private_state,
    gameState: row.game_state ?? null,
    finalStats: row.final_stats,
    isOnline: row.is_online,
    lastSeenAt: row.last_seen_at,
    kickedAt: row.kicked_at,
    kickedBy: row.kicked_by,
    joinedAt: row.joined_at,
    updatedAt: row.updated_at,
  }
}

function mapMessage(row: MessageRow): MpMessage {
  return {
    id: row.id,
    roomId: row.room_id,
    playerId: row.player_id,
    presetCode: row.preset_code,
    text: QUICK_CHAT_PRESETS[row.preset_code],
    createdAt: row.created_at,
  }
}

function mapVotekick(row: VotekickRow): MpVotekick {
  return {
    id: row.id,
    roomId: row.room_id,
    targetPlayerId: row.target_player_id,
    voterId: row.voter_id,
    result: row.result,
    createdAt: row.created_at,
  }
}

export function readSupabaseConfigFromEnv(env: Record<string, string | undefined> = process.env): SupabaseStoreConfig {
  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, '')
  const secretKey = env.SUPABASE_SECRET_KEY?.trim()
  if (!url || !secretKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY environment variable')
  }
  return { url, secretKey }
}

function firstRow<T>(rows: T[]): T {
  const row = rows[0]
  if (!row) throw new Error('Supabase returned empty representation')
  return row
}

export class SupabaseMultiplayerStore implements MultiplayerStore {
  private readonly baseUrl: string
  private readonly secretKey: string
  private readonly fetchImpl: typeof fetch

  constructor(config: SupabaseStoreConfig) {
    this.baseUrl = config.url.replace(/\/+$/, '')
    this.secretKey = config.secretKey
    this.fetchImpl = config.fetchImpl ?? fetch
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers)
    headers.set('apikey', this.secretKey)
    headers.set('Authorization', `Bearer ${this.secretKey}`)
    headers.set('Content-Type', 'application/json')

    const response = await this.fetchImpl(`${this.baseUrl}/rest/v1/${path}`, {
      ...init,
      headers,
    })

    if (!response.ok) {
      const body = await response.text()
      throw new Error(`Supabase request failed (${response.status}): ${body}`)
    }

    if (response.status === 204) return undefined as T
    return (await response.json()) as T
  }

  async createRoom(input: CreateMpRoomInput): Promise<MpRoom> {
    const rows = await this.request<RoomRow[]>('mp_rooms', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        room_code: input.roomCode,
        seed: input.seed,
        country_id: input.countryId,
        crime_id: input.crimeId,
        sentence_total: input.sentenceTotal,
        initial_stats: input.initialStats,
        family_support: input.familySupport,
      }),
    })
    return mapRoom(firstRow(rows))
  }

  async getRoomById(roomId: string): Promise<MpRoom | null> {
    const rows = await this.request<RoomRow[]>(`mp_rooms?id=eq.${encodeURIComponent(roomId)}&limit=1`)
    return rows[0] ? mapRoom(rows[0]) : null
  }

  async getRoomByCode(roomCode: string): Promise<MpRoom | null> {
    const rows = await this.request<RoomRow[]>(`mp_rooms?room_code=eq.${encodeURIComponent(roomCode)}&limit=1`)
    return rows[0] ? mapRoom(rows[0]) : null
  }

  async updateRoom(roomId: string, patch: UpdateMpRoomPatch): Promise<MpRoom> {
    const body: Record<string, unknown> = {}
    if (patch.hostPlayerId !== undefined) body.host_player_id = patch.hostPlayerId
    if (patch.currentMonth !== undefined) body.current_month = patch.currentMonth
    if (patch.status !== undefined) body.status = patch.status
    if (patch.sharedSpeed !== undefined) body.shared_speed = patch.sharedSpeed
    if (patch.sharedSpeedUpdatedBy !== undefined) body.shared_speed_updated_by = patch.sharedSpeedUpdatedBy
    if (patch.sharedSpeedUpdatedAt !== undefined) body.shared_speed_updated_at = patch.sharedSpeedUpdatedAt
    if (patch.currentTurnStartedAt !== undefined) body.current_turn_started_at = patch.currentTurnStartedAt
    if (patch.startedAt !== undefined) body.started_at = patch.startedAt
    if (patch.finishedAt !== undefined) body.finished_at = patch.finishedAt

    const rows = await this.request<RoomRow[]>(`mp_rooms?id=eq.${encodeURIComponent(roomId)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(body),
    })
    return mapRoom(firstRow(rows))
  }

  async addPlayer(input: AddMpPlayerInput): Promise<MpPlayerRecord> {
    const rows = await this.request<PlayerRow[]>('mp_players', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        ...(input.id ? { id: input.id } : {}),
        room_id: input.roomId,
        display_name: input.displayName,
        player_token_hash: input.playerTokenHash,
        health_band: toHealthBand(input.privateState.stats.health),
        respect: input.respect,
        gang_tier: input.gangTier,
        private_state: input.privateState,
        ...(input.gameState !== undefined ? { game_state: input.gameState } : {}),
      }),
    })
    return mapPlayer(firstRow(rows))
  }

  async listPlayers(roomId: string): Promise<MpPlayerRecord[]> {
    const rows = await this.request<PlayerRow[]>(
      `mp_players?room_id=eq.${encodeURIComponent(roomId)}&order=joined_at.asc`,
    )
    return rows.map(mapPlayer)
  }

  async getPlayerById(playerId: string): Promise<MpPlayerRecord | null> {
    const rows = await this.request<PlayerRow[]>(`mp_players?id=eq.${encodeURIComponent(playerId)}&limit=1`)
    return rows[0] ? mapPlayer(rows[0]) : null
  }

  async getPlayerByRoomAndTokenHash(roomId: string, tokenHash: string): Promise<MpPlayerRecord | null> {
    const rows = await this.request<PlayerRow[]>(
      `mp_players?room_id=eq.${encodeURIComponent(roomId)}&player_token_hash=eq.${encodeURIComponent(tokenHash)}&limit=1`,
    )
    return rows[0] ? mapPlayer(rows[0]) : null
  }

  async countPlayersByRoom(roomId: string): Promise<number> {
    const rows = await this.request<Array<{ id: string }>>(
      `mp_players?room_id=eq.${encodeURIComponent(roomId)}&select=id`,
    )
    return rows.length
  }

  async deleteLobbyRoom(roomId: string): Promise<void> {
    await this.request(`mp_rooms?id=eq.${encodeURIComponent(roomId)}&status=eq.lobby`, { method: 'DELETE' })
  }

  async deleteLobbyPlayer(roomId: string, playerId: string): Promise<void> {
    await this.request(`mp_players?room_id=eq.${encodeURIComponent(roomId)}&id=eq.${encodeURIComponent(playerId)}`, { method: 'DELETE' })
  }

  async writeTurn(room: MpRoom, roster: MpPlayerRecord[], actorId: string, stance: MpStance, changes: StoryWrite[], finish: boolean, now: string) {
    const applied = await this.request<boolean>('rpc/mp_write_turn', {
      method: 'POST',
      body: JSON.stringify({
        room_key: room.id, expected_month: room.currentMonth, actor_id: actorId, stance, finish, turn_time: now,
        roster: roster.map(p => ({ id: p.id, previous: p.gameState ?? null, committed: p.committedStance })),
        changes: changes.map(({ player, next }) => ({
          id: player.id, previous: player.gameState ?? null, status: player.status, next,
          health_band: toHealthBand(next.player.stats.health),
        })),
      }),
    })
    if (!applied) throw new MpError(409, 'CONFLICT', 'Phòng vừa thay đổi. Hãy kiểm tra và chốt lại.')
  }

  async writeStory(room: MpRoom, changes: StoryWrite[], finish: boolean) {
    const applied = await this.request<boolean>('rpc/mp_write_story', {
      method: 'POST',
      body: JSON.stringify({ room_key: room.id, expected_month: room.currentMonth, finish,
        changes: changes.map(({ player, next }) => ({
          id: player.id, previous: player.gameState ?? null, status: player.status, next,
          health_band: toHealthBand(next.player.stats.health),
        })),
      }),
    })
    if (!applied) throw new MpError(409, 'CONFLICT', 'Trạng thái phòng đã thay đổi. Hãy thử lại.')
  }

  async updatePlayer(playerId: string, patch: UpdateMpPlayerPatch): Promise<MpPlayerRecord> {
    const body: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (patch.currentMonth !== undefined) body.current_month = patch.currentMonth
    if (patch.status !== undefined) body.status = patch.status
    if (patch.respect !== undefined) body.respect = patch.respect
    if (patch.gangTier !== undefined) body.gang_tier = patch.gangTier
    if (patch.solitaryMonths !== undefined) body.solitary_months = patch.solitaryMonths
    if (patch.intendedStance !== undefined) body.intended_stance = patch.intendedStance
    if (patch.committedStance !== undefined) body.committed_stance = patch.committedStance
    if (patch.committedAt !== undefined) body.committed_at = patch.committedAt
    if (patch.privateState !== undefined) {
      body.private_state = patch.privateState
      body.health_band = toHealthBand(patch.privateState.stats.health)
    }
    if (patch.gameState !== undefined) body.game_state = patch.gameState
    if (patch.finalStats !== undefined) body.final_stats = patch.finalStats
    if (patch.isOnline !== undefined) body.is_online = patch.isOnline
    if (patch.lastSeenAt !== undefined) body.last_seen_at = patch.lastSeenAt
    if (patch.kickedAt !== undefined) body.kicked_at = patch.kickedAt
    if (patch.kickedBy !== undefined) body.kicked_by = patch.kickedBy

    const rows = await this.request<PlayerRow[]>(`mp_players?id=eq.${encodeURIComponent(playerId)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(body),
    })
    return mapPlayer(firstRow(rows))
  }

  async addMessage(roomId: string, playerId: string, presetCode: QuickChatCode): Promise<MpMessage> {
    let rows: MessageRow[]
    try {
      rows = await this.request<MessageRow[]>('mp_messages', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          room_id: roomId,
          player_id: playerId,
          preset_code: presetCode,
        }),
      })
    } catch (err) {
      if (err instanceof Error && err.message.includes('mp_messages_preset_code_check')) {
        throw new MpError(409, 'CONFLICT', 'Máy chủ CSDL chưa chạy migration 005 cho câu thoại mới.')
      }
      throw err
    }
    return mapMessage(firstRow(rows))
  }

  async listMessages(roomId: string, limit = 20): Promise<MpMessage[]> {
    const rows = await this.request<MessageRow[]>(
      `mp_messages?room_id=eq.${encodeURIComponent(roomId)}&order=created_at.desc&limit=${limit}`,
    )
    return rows.map(mapMessage).reverse()
  }

  async addVotekick(roomId: string, targetPlayerId: string, voterId: string) {
    return this.request<{ votes: number; needed: number; passed: boolean } | null>('rpc/mp_cast_kick', {
      method: 'POST', body: JSON.stringify({ r: roomId, target: targetPlayerId, voter: voterId }),
    })
  }

  async listVotekicks(roomId: string): Promise<MpVotekick[]> {
    const rows = await this.request<VotekickRow[]>(
      `mp_votekicks?room_id=eq.${encodeURIComponent(roomId)}&order=created_at.desc`,
    )
    return rows.map(mapVotekick)
  }

}
