import type {
  MpCountryId,
  MpMessage,
  MpPlayerRecord,
  MpPlayerStatus,
  MpPrivateState,
  MpRoom,
  MpRoomStatus,
  MpSpeed,
  MpStance,
  MpStats,
  MpVotekick,
  QuickChatCode,
} from '../../domain/multiplayer.js'

export interface CreateMpRoomInput {
  roomCode: string
  seed: string
  countryId: MpCountryId
  crimeId: string
  sentenceTotal: number
  initialStats: MpStats
  familySupport: number
}

export interface AddMpPlayerInput {
  id?: string
  roomId: string
  displayName: string
  playerTokenHash: string
  privateState: MpPrivateState
  gameState?: unknown | null
  respect: number
  gangTier: number
}

export interface UpdateMpPlayerPatch {
  currentMonth?: number
  status?: MpPlayerStatus
  respect?: number
  gangTier?: number
  solitaryMonths?: number
  intendedStance?: MpStance | null
  committedStance?: MpStance | null
  committedAt?: string | null
  privateState?: MpPrivateState
  gameState?: unknown | null
  finalStats?: MpStats | null
  isOnline?: boolean
  lastSeenAt?: string
  kickedAt?: string | null
  kickedBy?: string[] | null
}

export interface UpdateMpRoomPatch {
  hostPlayerId?: string | null
  currentMonth?: number
  status?: MpRoomStatus
  sharedSpeed?: MpSpeed
  sharedSpeedUpdatedBy?: string | null
  sharedSpeedUpdatedAt?: string | null
  currentTurnStartedAt?: string | null
  startedAt?: string | null
  finishedAt?: string | null
}

export interface StoryWrite {
  player: MpPlayerRecord
  next: import('../../domain/mpTurnEngine.js').MpGameState
}

export interface MultiplayerStore {
  writeTurn(room: MpRoom, roster: MpPlayerRecord[], actorId: string, stance: MpStance, changes: StoryWrite[], finish: boolean, now: string): Promise<void>
  writeStory(room: MpRoom, changes: StoryWrite[], finish: boolean): Promise<void>
  deleteLobbyRoom(roomId: string): Promise<void>
  deleteLobbyPlayer(roomId: string, playerId: string): Promise<void>
  createRoom(input: CreateMpRoomInput): Promise<MpRoom>
  getRoomById(roomId: string): Promise<MpRoom | null>
  getRoomByCode(roomCode: string): Promise<MpRoom | null>
  updateRoom(roomId: string, patch: UpdateMpRoomPatch): Promise<MpRoom>
  addPlayer(input: AddMpPlayerInput): Promise<MpPlayerRecord>
  listPlayers(roomId: string): Promise<MpPlayerRecord[]>
  getPlayerById(playerId: string): Promise<MpPlayerRecord | null>
  getPlayerByRoomAndTokenHash(roomId: string, tokenHash: string): Promise<MpPlayerRecord | null>
  countPlayersByRoom(roomId: string): Promise<number>
  updatePlayer(playerId: string, patch: UpdateMpPlayerPatch): Promise<MpPlayerRecord>
  addMessage(roomId: string, playerId: string, presetCode: QuickChatCode): Promise<MpMessage>
  listMessages(roomId: string, limit?: number): Promise<MpMessage[]>
  addVotekick(roomId: string, targetPlayerId: string, voterId: string): Promise<{ votes: number; needed: number; passed: boolean } | null>
  listVotekicks(roomId: string): Promise<MpVotekick[]>
}
