export type MpCountryId = 'US' | 'VN' | 'SV' | 'NO'
export type MpRoomStatus = 'lobby' | 'playing' | 'finished'
export type MpPlayerStatus =
  | 'in_prison'
  | 'released'
  | 'deceased'
  | 'escaped'
  | 'exonerated'
  | 'recidivist'
  | 'kicked'

export type MpStance = 'HARD_LABOR' | 'TRAIN_STUDY' | 'SOCIALIZE' | 'LAY_LOW'
export type MpSpeed = 1 | 4 | 16
export type HealthBand = 'khỏe' | 'mệt' | 'yếu' | 'nguy kịch'
export type PresenceStatus = 'active' | 'idle' | 'offline'

export const PRESENCE_IDLE_SECONDS = 120
export const PRESENCE_OFFLINE_SECONDS = 300

export const QUICK_CHAT_PRESETS = {
  COME_HARD_LABOR: 'Cùng HARD_LABOR nhé?',
  I_PICK_TRAIN_STUDY: 'Tôi chọn TRAIN_STUDY',
  I_PICK_SOCIALIZE: 'Tôi chọn SOCIALIZE',
  I_PICK_LAY_LOW: 'Tôi chọn LAY_LOW',
  I_AM_AFK: 'Tôi AFK',
  WAIT_FOR_ME: 'Chờ tôi',
  KEEP_SILENT: 'Ngậm miệng giữ luật, đừng đứa nào khai!',
  WATCH_SNITCH: 'Trong buồng có mùi chim mồi phản bội...',
  NEED_FUNDS_HELP: 'Đang nguy kịch máu/tiền, cứu tao tháng này!',
  COVER_SHAKEDOWN: 'Có biến khám buồng, bọc lót cho nhau!',
  PLAN_BREAKOUT: 'Đêm nay mở nắp cống — đi chung hay ở lại?',
  PAY_DEBT_NOW: 'Nợ máu tới hạn rồi, sòng phẳng đi!',
} as const

export type QuickChatCode = keyof typeof QUICK_CHAT_PRESETS

export type MpDilemmaId =
  | 'DILEMMA_INTERROGATION_00'
  | 'DILEMMA_SHAKEDOWN'
  | 'DILEMMA_BLOOD_DEBT'
  | 'DILEMMA_RIOT_CELL'
  | 'DILEMMA_ESCAPE_PACT'

export type MpTransferAction = 'GIFT_FUNDS' | 'SMUGGLE_MEDS' | 'EXTORT_CELLMATE'
export type MpOutsideAction = 'SEND_CARE_PACK' | 'SMUGGLE_CONTRABAND' | 'RAID_STASH'

export interface MpDilemmaOption {
  id: string
  label: string
  hint: string
}

export interface MpSharedDilemmaView {
  id: MpDilemmaId
  month: number
  kicker: string
  title: string
  description: string
  options: MpDilemmaOption[]
  readyCount: number
  totalCount: number
  waitingNames: string[]
  myChoice: string | null
}

export interface MpCaseBrief {
  kicker: string
  title: string
  synopsis: string
  stakes: string
}

export interface MpRoomStoryView {
  caseBrief: MpCaseBrief
  interrogationResolved: boolean
  roomAlert: string | null
  activeDilemma: MpSharedDilemmaView | null
  canTransferThisMonth: boolean
  canActOutsideThisMonth: boolean
}

export interface MpStats {
  health: number
  sanity: number
  rehab: number
  respect: number
  funds: number
}

export interface MpPendingEffect {
  triggerMonth: number
  stats?: Partial<MpStats>
  note?: string
}

export interface MpPrivateState {
  stats: MpStats
  isSnitch: boolean
  isWrongful: boolean
  consequenceTags: string[]
  pendingEffects: MpPendingEffect[]
}

export interface MpRoom {
  id: string
  roomCode: string
  seed: string
  countryId: MpCountryId
  crimeId: string
  sentenceTotal: number
  initialStats: MpStats
  familySupport: number
  hostPlayerId: string | null
  currentMonth: number
  status: MpRoomStatus
  maxPlayers: number
  sharedSpeed: MpSpeed
  sharedSpeedUpdatedBy: string | null
  sharedSpeedUpdatedAt: string | null
  currentTurnStartedAt: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export type MpPhase = 'EARLY' | 'MID' | 'LATE' | 'POST_RELEASE'

export interface MpRngState {
  seed: number
  counter: number
}

export type MpPurchaseAction =
  | 'medicine'
  | 'letter'
  | 'lawyer'
  | 'discipline'
  | 'vn_care_pack'
  | 'vn_vocational_books'
  | 'us_commissary_snack'
  | 'us_phone_card'
  | 'sv_ration_trade'
  | 'sv_cell_protection'
  | 'no_grocery_cook'
  | 'no_course_material'
  | 'inmate_laundry'
  | 'inmate_intel'
  | 'inmate_smokes'
  | 'bm_burner_phone'
  | 'bm_hooch'
  | 'bm_contraband_deal'

export interface MpGameState {
  currentMonth: number
  phase: MpPhase
  currentStance: MpStance | null
  rngState: MpRngState
  player: {
    id: string
    name: string
    countryId: MpCountryId
    crimeId: string
    status: MpPlayerStatus
    stats: MpStats
    sentenceTotal: number
    sentenceRemaining: number
    served: number
    postMonth: number
    cleanMonths: number
    totalReductionsCount?: number
    reducedMonths?: number
    flags: {
      familySupport: number
      gangTier: number
      strikes: number
      solitaryMonths: number
      isSnitch: boolean
      isWrongful: boolean
      hasInmateContact?: boolean
    }
    consequenceTags: string[]
    spentMonth?: number
    lawyerBonus?: number
  }
  pendingEventId?: string | null
  recentEventCooldowns?: Record<string, number>
  eventLog: Array<{ month: number; title: string; text: string }>
  pendingEffects: MpPendingEffect[]
  interrogationResolved?: boolean
  dilemmaMonthResolved?: number
  dilemmaChoice?: { dilemmaId: MpDilemmaId; month: number; choiceId: string } | null
  transferMemories?: Array<{ month: number; text: string }>
  lastRoomAlert?: string | null
  transferMonth?: number
  outsideActionMonth?: number
}

export interface MpPlayerRecord {
  id: string
  roomId: string
  displayName: string
  playerTokenHash: string
  currentMonth: number
  status: MpPlayerStatus
  respect: number
  gangTier: number
  solitaryMonths: number
  intendedStance: MpStance | null
  committedStance: MpStance | null
  committedAt: string | null
  privateState: MpPrivateState
  gameState?: unknown | null
  finalStats: MpStats | null
  isOnline: boolean
  lastSeenAt: string
  kickedAt: string | null
  kickedBy: string[] | null
  joinedAt: string
  updatedAt: string
}

export interface PublicPlayerView {
  id: string
  name: string
  currentMonth: number
  status: MpPlayerStatus
  health: HealthBand
  respect: number
  gangTier: number
  solitaryMonths: number
  intendedStance: MpStance | null
  committedStance: MpStance | null
  lastSeenAt: string
  presenceStatus: PresenceStatus
}

export interface PrivatePlayerView extends PublicPlayerView {
  stats: MpStats
  isSnitch: boolean
  isWrongful: boolean
  consequenceTags: string[]
  pendingEffects: MpPendingEffect[]
  sentenceTotal?: number
  sentenceRemaining?: number
  recentLogs?: Array<{ month: number; title: string; text: string }>
  pendingEventId?: string | null
  spentMonth?: number
  hasInmateContact?: boolean
  strikes?: number
  familySupport?: number
  lawyerBonus?: number
  totalReductionsCount?: number
}

export interface MpMessage {
  id: string
  roomId: string
  playerId: string
  presetCode: QuickChatCode
  text: string
  createdAt: string
}

export interface MpVotekick {
  id: string
  roomId: string
  targetPlayerId: string
  voterId: string
  result: 'pending' | 'passed' | 'failed'
  createdAt: string
}

export interface MpRoomStateView {
  mpVersion: '2.5-mp-alpha'
  room: MpRoom
  self: PrivatePlayerView | null
  players: PublicPlayerView[]
  messages: MpMessage[]
}

export function toHealthBand(health: number): HealthBand {
  if (health >= 70) return 'khỏe'
  if (health >= 45) return 'mệt'
  if (health >= 25) return 'yếu'
  return 'nguy kịch'
}

export function computePresenceStatus(lastSeenAt: string | Date, now: Date = new Date()): PresenceStatus {
  const lastMs = lastSeenAt instanceof Date ? lastSeenAt.getTime() : Date.parse(lastSeenAt)
  if (!Number.isFinite(lastMs)) return 'offline'
  const elapsedSec = (now.getTime() - lastMs) / 1000
  if (elapsedSec < PRESENCE_IDLE_SECONDS) return 'active'
  if (elapsedSec < PRESENCE_OFFLINE_SECONDS) return 'idle'
  return 'offline'
}

export function toPublicPlayerView(player: MpPlayerRecord, now: Date = new Date()): PublicPlayerView {
  return {
    id: player.id,
    name: player.displayName,
    currentMonth: player.currentMonth,
    status: player.status,
    health: toHealthBand(player.privateState.stats.health),
    respect: player.respect,
    gangTier: player.gangTier,
    solitaryMonths: player.solitaryMonths,
    intendedStance: player.intendedStance,
    committedStance: player.committedStance,
    lastSeenAt: player.lastSeenAt,
    presenceStatus: computePresenceStatus(player.lastSeenAt, now),
  }
}

export function ownedGameState(player: MpPlayerRecord) {
  const state = player.gameState as MpGameState | null | undefined
  if (state != null && state.player?.id !== player.id) throw new Error('Invalid game state owner')
  return state
}

export function statsView({ health, sanity, rehab, respect, funds }: MpStats): MpStats {
  return { health, sanity, rehab, respect, funds }
}

export function effectView({ triggerMonth, stats, note }: MpPendingEffect): MpPendingEffect {
  return { triggerMonth, note, ...(stats && { stats: {
    health: stats.health, sanity: stats.sanity, rehab: stats.rehab, respect: stats.respect, funds: stats.funds,
  } }) }
}

export function logView({ month, title, text }: { month: number; title: string; text: string }) {
  return { month, title, text }
}

export function toPrivatePlayerView(player: MpPlayerRecord, now: Date = new Date()): PrivatePlayerView {
  const gs = ownedGameState(player)
  return {
    ...toPublicPlayerView(player, now),
    stats: statsView(player.privateState.stats),
    isSnitch: player.privateState.isSnitch,
    isWrongful: player.privateState.isWrongful,
    consequenceTags: [...player.privateState.consequenceTags],
    pendingEffects: player.privateState.pendingEffects.map(effectView),
    ...(gs?.player?.sentenceTotal !== undefined ? { sentenceTotal: gs.player.sentenceTotal } : {}),
    ...(gs?.player?.sentenceRemaining !== undefined ? { sentenceRemaining: gs.player.sentenceRemaining } : {}),
    ...(gs?.eventLog ? { recentLogs: gs.eventLog.slice(-60).map(logView) } : {}),
    ...(gs ? {
      pendingEventId: gs.pendingEventId ?? null,
      spentMonth: gs.player.spentMonth ?? -1,
      hasInmateContact: Boolean(gs.player.flags.hasInmateContact),
      strikes: gs.player.flags.strikes,
      familySupport: gs.player.flags.familySupport,
      lawyerBonus: gs.player.lawyerBonus ?? 0,
      totalReductionsCount: gs.player.totalReductionsCount ?? 0,
    } : {}),
  }
}

export function toRoomStateView(
  room: MpRoom,
  players: MpPlayerRecord[],
  messages: MpMessage[],
  viewerPlayerId: string | null,
  now: Date = new Date(),
): MpRoomStateView {
  const viewer = viewerPlayerId ? players.find(player => player.id === viewerPlayerId) ?? null : null
  return {
    mpVersion: '2.5-mp-alpha',
    room,
    self: viewer ? toPrivatePlayerView(viewer, now) : null,
    players: players.map(player => toPublicPlayerView(player, now)),
    messages,
  }
}
