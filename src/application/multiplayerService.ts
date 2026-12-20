import {
  applyMpInmateTransfer,
  applyMpOutsideAction,
  buildInitialMpGameState,
  buildMpCaseBrief,
  calculateSharedReputationDelta,
  calculateSharedStanceBonus,
  resolveMpPlayerMonth,
  resolveSharedMpDilemma,
  selectActiveMpDilemma,
  type MpCountryTuning,
  type MpGameState,
} from '../domain/mpTurnEngine.js'
import {
  MP_PURCHASES,
  applyMpPlayerPurchase,
  applyMpStoryForMonth,
  resolveMpPlayerChoice,
  syncMpInmateContact,
  type MpEventRaw,
  type MpMonthlyItemRaw,
  type MpStoryCatalog,
} from '../domain/mpStoryAndShop.js'
import {
  QUICK_CHAT_PRESETS,
  ownedGameState,
  statsView,
  effectView,
  logView,
  toPublicPlayerView,
  toPrivatePlayerView,
  type MpCountryId,
  type MpMessage,
  type MpOutsideAction,
  type MpRoomStoryView,
  type MpTransferAction,
  type MpVotekick,
  type MpPlayerRecord,
  type MpPurchaseAction,
  type MpRoom,
  type MpSpeed,
  type MpStance,
  type MpStats,
  type PrivatePlayerView,
  type PublicPlayerView,
  type QuickChatCode,
} from '../domain/multiplayer.js'
import type { CatalogStore } from './ports/catalogStore.js'
import type { MultiplayerStore } from './ports/multiplayerStore.js'
import type { TokenHasher } from './ports/tokenHasher.js'

export type MpErrorCode = 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'BAD_REQUEST' | 'INTERNAL'

export class MpError extends Error {
  readonly status: number
  readonly code: MpErrorCode
  readonly details?: Record<string, unknown>

  constructor(status: number, code: MpErrorCode, message: string, details?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

export interface MpRoomView {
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
  status: MpRoom['status']
  maxPlayers: number
  sharedSpeed: MpSpeed
  sharedSpeedUpdatedBy: string | null
  sharedSpeedUpdatedAt: string | null
  currentTurnStartedAt: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface MpCreateOrJoinResult {
  room: MpRoomView
  me: {
    id: string
    name: string
    playerToken: string
  }
}

export interface MpGetRoomResult {
  mpVersion: '2.5-mp-alpha'
  room: MpRoomView
  players: PublicPlayerView[]
  myPrivate: PrivatePlayerView
  recentChats: MpMessage[]
  soloState?: MpGameState
  storyState?: MpRoomStoryView
  kickVotes: ReturnType<typeof summarizeVotes>[]
}

function summarizeVotes(targetPlayerId: string, ballots: MpVotekick[], activeCount: number, viewerId: string) {
  const targetVotes = ballots.filter(v => v.targetPlayerId === targetPlayerId)
  const votes = targetVotes.length
  const needed = Math.max(1, Math.min(activeCount - 1, Math.ceil(activeCount * 2 / 3)))
  return { targetPlayerId, votes, needed, passed: needed > 0 && votes >= needed,
    hasVoted: targetVotes.some(v => v.voterId === viewerId) }
}

const VALID_STANCES = new Set<MpStance>(['HARD_LABOR', 'TRAIN_STUDY', 'SOCIALIZE', 'LAY_LOW'])
const VALID_SPEEDS = new Set<MpSpeed>([1, 4, 16])
const VALID_TRANSFERS = new Set<MpTransferAction>(['GIFT_FUNDS', 'SMUGGLE_MEDS', 'EXTORT_CELLMATE'])
const VALID_OUTSIDE_ACTIONS = new Set<MpOutsideAction>(['SEND_CARE_PACK', 'SMUGGLE_CONTRABAND', 'RAID_STASH'])
const ROOM_CODE_REGEX = /^[A-Z0-9]{6,10}$/i

interface WeightedItem {
  spawnWeight?: number
}

interface CatalogCountryRaw extends WeightedItem {
  id: MpCountryId
  gameplayTuning?: {
    spawnWeight?: number
    monthlyDecay?: { health: number; sanity: number }
    sentenceReviewMod?: number
    minSentenceRatioForReview?: number
  }
}

interface CatalogCrimeRaw extends WeightedItem {
  id: string
  name?: string
  category?: string
  spawnWeight?: number
  sentenceMonths: { min: number; max: number }
  initialStats: MpStats
  familySupport: number
  defaultGangTierIfHasGangs?: number
  isWrongful?: boolean
}

function pickWeighted<T>(items: T[], weightOf: (item: T) => number, rng: () => number): T {
  const total = items.reduce((sum, item) => sum + Math.max(0, weightOf(item)), 0)
  if (total <= 0) return items[0]!
  let roll = rng() * total
  for (const item of items) {
    roll -= Math.max(0, weightOf(item))
    if (roll <= 0) return item
  }
  return items[items.length - 1]!
}

function validatePlayerName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new MpError(400, 'BAD_REQUEST', 'Tên người chơi không hợp lệ.')
  }
  const trimmed = raw.trim()
  if (trimmed.length < 1 || trimmed.length > 50) {
    throw new MpError(400, 'BAD_REQUEST', 'Tên người chơi phải từ 1 đến 50 ký tự.')
  }
  return trimmed
}

function makeRoomCode(rng: () => number): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let out = ''
  for (let i = 0; i < 6; i++) {
    out += alphabet[Math.floor(rng() * alphabet.length) % alphabet.length]
  }
  return out
}

function toRoomView(room: MpRoom): MpRoomView {
  return {
    id: room.id,
    roomCode: room.roomCode,
    seed: room.seed,
    countryId: room.countryId,
    crimeId: room.crimeId,
    sentenceTotal: room.sentenceTotal,
    initialStats: statsView(room.initialStats),
    familySupport: room.familySupport,
    hostPlayerId: room.hostPlayerId,
    currentMonth: room.currentMonth,
    status: room.status,
    maxPlayers: room.maxPlayers,
    sharedSpeed: room.sharedSpeed,
    sharedSpeedUpdatedBy: room.sharedSpeedUpdatedBy,
    sharedSpeedUpdatedAt: room.sharedSpeedUpdatedAt,
    currentTurnStartedAt: room.currentTurnStartedAt,
    createdAt: room.createdAt,
    startedAt: room.startedAt,
    finishedAt: room.finishedAt,
  }
}

export class MultiplayerService {
  private readonly store: MultiplayerStore
  private readonly catalogStore: CatalogStore
  private readonly tokenHasher: TokenHasher
  private readonly rng: () => number
  private readonly now: () => Date
  private readonly randomUuid: () => string
  private readonly turnWrites = new Map<string, Promise<unknown>>()
  private catalogCache: Promise<Awaited<ReturnType<CatalogStore['load']>>> | null = null

  private loadCatalogCached() {
    if (!this.catalogCache) {
      this.catalogCache = this.catalogStore.load().catch(err => {
        this.catalogCache = null
        throw err
      })
    }
    return this.catalogCache
  }

  private async serializeTurn<T>(roomRef: string, action: (id: string) => Promise<T>): Promise<T> {
    const room = await this.resolveRoom(roomRef)
    if (!room) throw new MpError(404, 'NOT_FOUND', 'Không tìm thấy phòng.')
    const previous = this.turnWrites.get(room.id) ?? Promise.resolve()
    const write = previous.catch(() => undefined).then(() => action(room.id))
    this.turnWrites.set(room.id, write)
    try { return await write } finally {
      if (this.turnWrites.get(room.id) === write) this.turnWrites.delete(room.id)
    }
  }

  constructor(
    store: MultiplayerStore,
    catalogStore: CatalogStore,
    tokenHasher: TokenHasher,
    options: { rng?: () => number; now?: () => Date; randomUuid?: () => string } = {},
  ) {
    this.store = store
    this.catalogStore = catalogStore
    this.tokenHasher = tokenHasher
    this.rng = options.rng ?? (() => Math.random())
    this.now = options.now ?? (() => new Date())
    this.randomUuid =
      options.randomUuid ??
      (() => `${Math.floor(this.rng() * 0xffffffff).toString(16).padStart(8, '0')}-${Date.now().toString(16)}`)
  }

  private async resolveRoom(roomRef: string): Promise<MpRoom | null> {
    const trimmed = roomRef.trim()
    if (!trimmed) return null
    if (ROOM_CODE_REGEX.test(trimmed)) {
      const byCode = await this.store.getRoomByCode(trimmed.toUpperCase())
      if (byCode) return byCode
    }
    return this.store.getRoomById(trimmed)
  }

  private async authenticate(roomRef: string, rawToken?: string): Promise<{ room: MpRoom; player: MpPlayerRecord }> {
    const token = rawToken?.trim()
    if (!token) {
      throw new MpError(401, 'UNAUTHORIZED', 'Thiếu X-Player-Token.')
    }
    const room = await this.resolveRoom(roomRef)
    if (!room) {
      throw new MpError(404, 'NOT_FOUND', 'Không tìm thấy phòng chơi.')
    }
    const tokenHash = this.tokenHasher.hash(token)
    const player = await this.store.getPlayerByRoomAndTokenHash(room.id, tokenHash)
    if (!player) {
      throw new MpError(401, 'UNAUTHORIZED', 'X-Player-Token không hợp lệ hoặc không thuộc phòng này.')
    }
    return { room, player }
  }

  async createRoom(hostNameInput: unknown): Promise<MpCreateOrJoinResult> {
    const hostName = validatePlayerName(hostNameInput)
    const catalog = await this.catalogStore.load()
    const countries = catalog.countries as unknown as CatalogCountryRaw[]
    const crimes = catalog.crimes as unknown as CatalogCrimeRaw[]
    if (!countries.length || !crimes.length) {
      throw new MpError(500, 'INTERNAL', 'Dữ liệu quốc gia hoặc tội danh chưa sẵn sàng.')
    }

    const pickedCountry = pickWeighted(
      countries,
      c => c.gameplayTuning?.spawnWeight ?? c.spawnWeight ?? 1,
      this.rng,
    )
    const pickedCrime = pickWeighted(crimes, c => c.spawnWeight ?? 1, this.rng)
    const minM = pickedCrime.sentenceMonths.min
    const maxM = pickedCrime.sentenceMonths.max
    const sentenceTotal = minM + Math.floor(this.rng() * (maxM - minM + 1))
    const familySupport = pickedCountry.id === 'SV' ? 0 : pickedCrime.familySupport
    const initialStats: MpStats = { ...pickedCrime.initialStats }
    const seed = `${pickedCountry.id}-${this.now().getUTCFullYear()}-${this.randomUuid().slice(0, 6).toUpperCase()}`

    const room = await this.store.createRoom({
      roomCode: makeRoomCode(this.rng),
      seed,
      countryId: pickedCountry.id,
      crimeId: pickedCrime.id,
      sentenceTotal,
      initialStats,
      familySupport,
    })

    const rawToken = this.randomUuid()
    const hostId = this.randomUuid()
    const gangTier =
      pickedCountry.id === 'US' || pickedCountry.id === 'SV' ? (pickedCrime.defaultGangTierIfHasGangs ?? 0) : 0
    const initialGameState = buildInitialMpGameState({
      roomSeed: room.seed,
      playerId: hostId,
      displayName: hostName,
      countryId: pickedCountry.id,
      crimeId: pickedCrime.id,
      sentenceTotal,
      initialStats,
      familySupport,
      gangTier,
      isWrongful: Boolean(pickedCrime.isWrongful),
    })
    const hostPlayer = await this.store.addPlayer({
      id: hostId,
      roomId: room.id,
      displayName: hostName,
      playerTokenHash: this.tokenHasher.hash(rawToken),
      respect: initialStats.respect,
      gangTier,
      gameState: initialGameState,
      privateState: {
        stats: { ...initialStats },
        isSnitch: false,
        isWrongful: Boolean(pickedCrime.isWrongful),
        consequenceTags: [],
        pendingEffects: [],
      },
    })

    const updatedRoom = await this.store.updateRoom(room.id, { hostPlayerId: hostPlayer.id })
    return {
      room: toRoomView(updatedRoom),
      me: { id: hostPlayer.id, name: hostPlayer.displayName, playerToken: rawToken },
    }
  }

  async joinRoom(roomRef: string, playerNameInput: unknown): Promise<MpCreateOrJoinResult> {
    return this.serializeTurn(roomRef, id => this.joinLobby(id, playerNameInput))
  }

  private async joinLobby(roomRef: string, playerNameInput: unknown): Promise<MpCreateOrJoinResult> {
    const playerName = validatePlayerName(playerNameInput)
    const room = await this.resolveRoom(roomRef)
    if (!room) {
      throw new MpError(404, 'NOT_FOUND', 'Không tìm thấy phòng chơi.')
    }
    if (room.status !== 'lobby') {
      throw new MpError(409, 'CONFLICT', 'Phòng đã bắt đầu hoặc đã kết thúc.')
    }
    const existingCount = await this.store.countPlayersByRoom(room.id)
    if (existingCount >= room.maxPlayers) {
      throw new MpError(409, 'CONFLICT', 'Phòng đã đủ người chơi.')
    }

    const catalog = await this.catalogStore.load()
    const crime = (catalog.crimes as unknown as CatalogCrimeRaw[]).find(c => c.id === room.crimeId)
    const gangTier =
      room.countryId === 'US' || room.countryId === 'SV' ? (crime?.defaultGangTierIfHasGangs ?? 0) : 0

    const rawToken = this.randomUuid()
    const playerId = this.randomUuid()
    const initialGameState = buildInitialMpGameState({
      roomSeed: room.seed,
      playerId,
      displayName: playerName,
      countryId: room.countryId,
      crimeId: room.crimeId,
      sentenceTotal: room.sentenceTotal,
      initialStats: room.initialStats,
      familySupport: room.familySupport,
      gangTier,
      isWrongful: Boolean(crime?.isWrongful),
    })
    const player = await this.store.addPlayer({
      id: playerId,
      roomId: room.id,
      displayName: playerName,
      playerTokenHash: this.tokenHasher.hash(rawToken),
      respect: room.initialStats.respect,
      gangTier,
      gameState: initialGameState,
      privateState: {
        stats: { ...room.initialStats },
        isSnitch: false,
        isWrongful: Boolean(crime?.isWrongful),
        consequenceTags: [],
        pendingEffects: [],
      },
    })

    let latestRoom = room
    if (existingCount + 1 >= room.maxPlayers) {
      latestRoom = await this.startLobby(room.id)
    }

    return {
      room: toRoomView(latestRoom),
      me: { id: player.id, name: player.displayName, playerToken: rawToken },
    }
  }

  private startLobby(id: string) {
    const now = this.now().toISOString()
    return this.store.updateRoom(id, { status: 'playing', startedAt: now, currentTurnStartedAt: now })
  }

  async lobbyAction(roomRef: string, token: string | undefined, action: 'start' | 'leave' | 'kick', target?: unknown) {
    return this.serializeTurn(roomRef, async id => {
      const { room, player } = await this.authenticate(id, token)
      if (room.status !== 'lobby') throw new MpError(409, 'CONFLICT', 'Phòng không còn ở sảnh chờ.')
      const host = player.id === room.hostPlayerId
      if (action !== 'leave' && !host) throw new MpError(403, 'FORBIDDEN', 'Thao tác dành cho chủ phòng.')
      if (action === 'start') {
        if (await this.store.countPlayersByRoom(id) < 2) throw new MpError(409, 'CONFLICT', 'Cần ít nhất 2 người để bắt đầu.')
        await this.startLobby(id)
      } else if (action === 'kick') {
        if (typeof target !== 'string' || target === player.id) throw new MpError(400, 'BAD_REQUEST', 'Thành viên không hợp lệ.')
        const members = await this.store.listPlayers(id)
        if (!members.some(p => p.id === target)) throw new MpError(404, 'NOT_FOUND', 'Thành viên đã rời phòng.')
        await this.store.deleteLobbyPlayer(id, target)
      } else if (host) {
        await this.store.deleteLobbyRoom(id)
      } else {
        await this.store.deleteLobbyPlayer(id, player.id)
      }
      return { ok: true }
    })
  }

  async forfeitRoom(roomRef: string, token: string | undefined) {
    return this.serializeTurn(roomRef, async id => {
      const { room, player } = await this.authenticate(id, token)
      if (room.status !== 'playing') throw new MpError(409, 'CONFLICT', 'Phòng không ở trạng thái đang chơi.')
      if (player.status === 'in_prison') {
        const now = this.now()
        const gs = ownedGameState(player) ?? this.rebuildFallbackGameState(room, player)
        const nextState = structuredClone(gs)
        nextState.player.status = 'deceased'
        nextState.eventLog.push({
          month: nextState.currentMonth,
          title: 'Rời phòng',
          text: 'Bạn đã rời khỏi ván chơi nhiều người.',
        })
        await this.store.updatePlayer(player.id, {
          status: 'deceased',
          intendedStance: null,
          committedStance: null,
          committedAt: null,
          gameState: nextState,
          finalStats: { ...nextState.player.stats },
          lastSeenAt: now.toISOString(),
        })
        await this.finalizeRoomAfterPlayerExit(room, player, now)
      }
      return { ok: true }
    })
  }

  private async finalizeRoomAfterPlayerExit(room: MpRoom, actor: MpPlayerRecord, now: Date) {
    const players = await this.store.listPlayers(room.id)
    const active = players.filter(p => p.status === 'in_prison')
    if (active.length <= 1) {
      await this.store.updateRoom(room.id, {
        status: 'finished',
        finishedAt: now.toISOString(),
      })
      return
    }
    if (active.every(p => p.committedStance !== null)) {
      const ref = active[0]!
      await this.resolveCommitted(room, ref, ref.committedStance!, now)
    } else {
      void actor
    }
  }

  async getRoomState(roomRef: string, rawToken?: string): Promise<MpGetRoomResult> {
    const { room, player } = await this.authenticate(roomRef, rawToken)
    const now = this.now()
    const nowIso = now.toISOString()
    await this.store.updatePlayer(player.id, { lastSeenAt: nowIso, isOnline: true })

    const [players, recentChats, ballots, catalog] = await Promise.all([
      this.store.listPlayers(room.id),
      this.store.listMessages(room.id, 20),
      room.status === 'playing' ? this.store.listVotekicks(room.id) : [],
      this.loadCatalogCached(),
    ])

    const updatedViewer = players.find(p => p.id === player.id) ?? player
    const active = players.filter(p => p.status === 'in_prison')
    const storyState = this.buildStoryStateView(room, players, updatedViewer, catalog.crimes as unknown as CatalogCrimeRaw[])
    return {
      mpVersion: '2.5-mp-alpha',
      room: toRoomView(room),
      players: players.map(p => toPublicPlayerView(p, now)),
      myPrivate: toPrivatePlayerView(updatedViewer, now),
      recentChats,
      storyState,
      ...(room.status === 'finished' && active.length === 1 && active[0]?.id === player.id
        ? { soloState: this.soloView(room, updatedViewer) } : {}),
      kickVotes: active.map(p => summarizeVotes(p.id, ballots.filter(v => active.some(a => a.id === v.voterId)), active.length, player.id)),
    }
  }

  private buildStoryStateView(
    room: MpRoom,
    players: MpPlayerRecord[],
    viewer: MpPlayerRecord,
    crimes: CatalogCrimeRaw[],
  ): MpRoomStoryView {
    const crimeMeta = crimes.find(c => c.id === room.crimeId)
    const caseBrief = buildMpCaseBrief({
      crimeId: room.crimeId,
      crimeName: crimeMeta?.name,
      crimeCategory: crimeMeta?.category,
      isWrongful: crimeMeta?.isWrongful,
    })
    const active = players.filter(p => p.status === 'in_prison')
    const viewerState = ownedGameState(viewer) ?? this.rebuildFallbackGameState(room, viewer)
    const activeStates = active.map(a => ({
      record: a,
      state: ownedGameState(a) ?? this.rebuildFallbackGameState(room, a),
    }))
    const interrogationResolved =
      room.currentMonth > 0 || (activeStates.length > 0 && activeStates.every(s => Boolean(s.state.interrogationResolved)))

    let activeDilemma: MpRoomStoryView['activeDilemma'] = null
    if (room.status === 'playing' && active.length >= 2) {
      const allResolvedForMonth =
        room.currentMonth > 0 && activeStates.every(s => s.state.dilemmaMonthResolved === room.currentMonth)
      const template = allResolvedForMonth ? null : selectActiveMpDilemma(room.seed, room.currentMonth, interrogationResolved)
      if (template) {
        const waitingNames: string[] = []
        let readyCount = 0
        for (const { record, state } of activeStates) {
          const picked =
            state.dilemmaChoice &&
            state.dilemmaChoice.dilemmaId === template.id &&
            state.dilemmaChoice.month === room.currentMonth
              ? state.dilemmaChoice.choiceId
              : null
          if (picked) readyCount++
          else waitingNames.push(record.displayName)
        }
        const myChoice =
          viewer.status === 'in_prison' &&
          viewerState.dilemmaChoice &&
          viewerState.dilemmaChoice.dilemmaId === template.id &&
          viewerState.dilemmaChoice.month === room.currentMonth
            ? viewerState.dilemmaChoice.choiceId
            : null
        activeDilemma = {
          id: template.id,
          month: room.currentMonth,
          kicker: template.kicker,
          title: template.title,
          description: template.description,
          options: template.options.map(o => ({ ...o })),
          readyCount,
          totalCount: active.length,
          waitingNames,
          myChoice,
        }
      }
    }

    const canTransferThisMonth =
      room.status === 'playing' &&
      viewer.status === 'in_prison' &&
      active.length >= 2 &&
      viewerState.transferMonth !== room.currentMonth
    const canActOutsideThisMonth =
      room.status === 'playing' &&
      (viewer.status === 'released' || viewer.status === 'escaped') &&
      active.length >= 2 &&
      viewerState.outsideActionMonth !== room.currentMonth

    return {
      caseBrief,
      interrogationResolved,
      roomAlert: viewerState.lastRoomAlert ?? null,
      activeDilemma,
      canTransferThisMonth,
      canActOutsideThisMonth,
    }
  }

  async setIntendedStance(roomId: string, rawToken: string | undefined, stanceInput: unknown) {
    const { player } = await this.authenticate(roomId, rawToken)
    if (typeof stanceInput !== 'string' || !VALID_STANCES.has(stanceInput as MpStance)) {
      throw new MpError(400, 'BAD_REQUEST', 'Chế độ sinh hoạt không hợp lệ.')
    }
    if (player.status !== 'in_prison') {
      throw new MpError(409, 'CONFLICT', 'Người chơi hiện không còn ở trạng thái thụ án.')
    }
    if (player.committedStance !== null) {
      throw new MpError(409, 'CONFLICT', 'Bạn đã chốt chế độ sinh hoạt tháng này.')
    }

    const stance = stanceInput as MpStance
    await this.store.updatePlayer(player.id, {
      intendedStance: stance,
      lastSeenAt: this.now().toISOString(),
    })
    return { ok: true, intendedStance: stance }
  }

  private soloView(room: MpRoom, viewer: MpPlayerRecord): MpGameState {
    const state = ownedGameState(viewer) ?? this.rebuildFallbackGameState(room, viewer)
    const { id, name, countryId, crimeId, status, stats, flags, served, postMonth, cleanMonths,
      sentenceRemaining, sentenceTotal, consequenceTags } = state.player
    const { familySupport, gangTier, strikes, solitaryMonths, isSnitch, isWrongful } = flags
    return {
      currentMonth: state.currentMonth, currentStance: state.currentStance, phase: state.phase,
      rngState: { seed: state.rngState.seed, counter: state.rngState.counter },
      player: { id, name, countryId, crimeId, status, stats: statsView(stats), served, postMonth,
        cleanMonths, sentenceRemaining, sentenceTotal, consequenceTags: [...consequenceTags],
        flags: { familySupport, gangTier, strikes, solitaryMonths, isSnitch, isWrongful } },
      eventLog: state.eventLog.map(logView), pendingEffects: state.pendingEffects.map(effectView),
    }
  }

  private rebuildFallbackGameState(room: MpRoom, p: MpPlayerRecord): MpGameState {
    const base = buildInitialMpGameState({
      roomSeed: room.seed,
      playerId: p.id,
      displayName: p.displayName,
      countryId: room.countryId,
      crimeId: room.crimeId,
      sentenceTotal: room.sentenceTotal,
      initialStats: p.privateState.stats,
      familySupport: room.familySupport,
      gangTier: p.gangTier,
      isWrongful: p.privateState.isWrongful,
    })
    base.currentMonth = p.currentMonth
    base.player.served = p.currentMonth
    base.player.sentenceRemaining = Math.max(0, room.sentenceTotal - p.currentMonth)
    base.player.status = p.status
    base.player.flags.solitaryMonths = p.solitaryMonths
    base.player.flags.isSnitch = p.privateState.isSnitch
    base.player.consequenceTags = [...p.privateState.consequenceTags]
    base.pendingEffects = p.privateState.pendingEffects.map(e => ({ ...e }))
    return base
  }

  async commitStance(roomRef: string, rawToken: string | undefined, stanceInput: unknown, expectedMonth: unknown) {
    return this.serializeTurn(roomRef, async id => {
      const { room, player } = await this.authenticate(id, rawToken)
      if (!Number.isSafeInteger(expectedMonth) || Number(expectedMonth) < 0 ||
          typeof stanceInput !== 'string' || !VALID_STANCES.has(stanceInput as MpStance)) {
        throw new MpError(400, 'BAD_REQUEST', 'Tháng hoặc chế độ sinh hoạt không hợp lệ.')
      }
      const stance = stanceInput as MpStance
      if (room.currentMonth !== expectedMonth) {
        const state = ownedGameState(player)
        if (state?.currentMonth === Number(expectedMonth) + 1 && state.currentStance === stance) {
          return { ok: true, committedStance: stance, allCommitted: true, resolved: true, myPrivate: toPrivatePlayerView(player, this.now()) }
        }
        throw new MpError(409, 'CONFLICT', 'Tháng đã thay đổi. Hãy tải lại phòng.')
      }
      if (room.status !== 'playing' || player.status !== 'in_prison') {
        throw new MpError(409, 'CONFLICT', 'Bạn không thể chốt tháng trong trạng thái hiện tại.')
      }
      return this.resolveCommitted(room, player, stance, this.now(), true)
    })
  }

  private async resolveCommitted(room: MpRoom, player: MpPlayerRecord, stance: MpStance, now: Date, submit = false) {
    const nowIso = now.toISOString()
    const roster = (await this.store.listPlayers(room.id)).filter(p => p.status === 'in_prison')
    const actor = roster.find(p => p.id === player.id)
    const states = roster.map(p => ownedGameState(p) ?? this.rebuildFallbackGameState(room, p))
    const interrogationDone = room.currentMonth > 0 || states.every(s => s.interrogationResolved)
    const sharedDone = room.currentMonth > 0 && states.every(s => s.dilemmaMonthResolved === room.currentMonth)
    const sharedPending = roster.length >= 2 && !sharedDone && selectActiveMpDilemma(room.seed, room.currentMonth, interrogationDone)
    const pending = states.some(s => s.pendingEventId && (!submit || s.player.id === player.id))
    if (sharedPending || pending) {
      if (submit) throw new MpError(409, 'CONFLICT', 'Cần xử lý xong lựa chọn bắt buộc trước khi chốt tháng.')
      return { ok: true, committedStance: stance, allCommitted: false, resolved: false }
    }
    if (submit && (!actor || (actor.committedStance && actor.committedStance !== stance))) {
      throw new MpError(409, 'CONFLICT', 'Không thể đổi lựa chọn đã chốt.')
    }
    const activePlayers = roster.map(p => submit && p.id === player.id ? { ...p, committedStance: stance } : p)
    if (!activePlayers.length || activePlayers.some(p => !p.committedStance)) {
      if (submit && !actor?.committedStance) await this.store.writeTurn(room, roster, player.id, stance, [], false, nowIso)
      return { ok: true, committedStance: stance, allCommitted: false, resolved: false }
    }
    if (states.some(s => s.pendingEventId)) throw new MpError(409, 'CONFLICT', 'Phòng còn sự kiện chưa xử lý.')

    const catalog = await this.loadCatalogCached()
    const country = (catalog.countries as unknown as CatalogCountryRaw[]).find(c => c.id === room.countryId)
    const countryTuningRaw = country?.gameplayTuning as {
      monthlyDecay?: { health: number; sanity: number }
      sentenceReviewMod?: number
      minSentenceRatioForReview?: number
      violenceRate?: number
      legalCostMultiplier?: number
      features?: { hasGangs?: boolean }
    } | undefined
    const tuning: MpCountryTuning = {
      monthlyDecay: countryTuningRaw?.monthlyDecay ?? { health: -1, sanity: -1 },
      sentenceReviewMod: countryTuningRaw?.sentenceReviewMod,
      minSentenceRatioForReview: countryTuningRaw?.minSentenceRatioForReview,
    }
    const sharedBonus = calculateSharedStanceBonus(activePlayers)
    const sharedReputationDelta = calculateSharedReputationDelta(
      activePlayers.map(a => ({ status: a.status, respect: a.privateState.stats.respect })),
    )
    const storyCatalog: MpStoryCatalog = {
      events: (catalog.events as unknown as MpEventRaw[]) ?? [],
      micros: (catalog.micros as unknown as MpMonthlyItemRaw[]) ?? [],
      ambient: (catalog.ambient as unknown as MpMonthlyItemRaw[]) ?? [],
      passive: (catalog.passive as unknown as MpMonthlyItemRaw[]) ?? [],
      seasonal: (catalog.seasonal as unknown as MpMonthlyItemRaw[]) ?? [],
      violenceRate: countryTuningRaw?.violenceRate ?? 0.25,
      legalCostMultiplier: countryTuningRaw?.legalCostMultiplier ?? 1,
      hasGangs: Boolean(countryTuningRaw?.features?.hasGangs),
    }

    const resolvedMap = new Map<string, MpGameState>()
    for (const active of activePlayers) {
      const oldState = ownedGameState(active) ?? this.rebuildFallbackGameState(room, active)
      const nextState = resolveMpPlayerMonth(oldState, active.committedStance!, tuning, {
        sharedBonus,
        sharedReputationDelta,
      })
      nextState.pendingEventId = null
      if (nextState.player.status === 'in_prison' && storyCatalog.events.length > 0) {
        const prevLen = nextState.eventLog.length
        const storyRes = applyMpStoryForMonth(nextState, active.committedStance!, storyCatalog, nextState.rngState)
        nextState.rngState = storyRes.rng
        if (storyRes.recordedLog && nextState.eventLog.length > prevLen && prevLen > 0) {
          // Replace the generic "Tháng X: Hoàn thành chế độ..." line with the richer monthly story
          const prevEntry = nextState.eventLog[prevLen - 1]
          if (prevEntry && prevEntry.month === nextState.currentMonth && prevEntry.title === `Tháng ${nextState.currentMonth}`) {
            nextState.eventLog.splice(prevLen - 1, 1)
          }
        }
      }
      if (syncMpInmateContact(nextState)) {
        const last = nextState.eventLog[nextState.eventLog.length - 1]
        if (last && last.month === nextState.currentMonth) {
          last.text += ' · Mở khóa mục chi tiêu Bạn tù cho cả ván.'
        }
      }
      if (nextState.eventLog.length > 60) nextState.eventLog = nextState.eventLog.slice(-60)
      resolvedMap.set(active.id, nextState)
    }

    const changes = roster.map(p => ({ player: p, next: resolvedMap.get(p.id)! }))
    const allFinished = changes.filter(change => change.next.player.status === 'in_prison').length <= 1
    const signer = actor ?? activePlayers[0]!
    await this.store.writeTurn(room, roster, signer.id, signer.committedStance ?? stance, changes, allFinished, nowIso)
    const callerUpdatedRecord = await this.store.getPlayerById(player.id)

    return {
      ok: true,
      committedStance: stance,
      allCommitted: true,
      resolved: true,
      ...(callerUpdatedRecord ? { myPrivate: toPrivatePlayerView(callerUpdatedRecord, now) } : {}),
    }
  }

  async setSharedSpeed(roomRef: string, rawToken: string | undefined, speedInput: unknown) {
    const { room, player } = await this.authenticate(roomRef, rawToken)
    if (typeof speedInput !== 'number' || !VALID_SPEEDS.has(speedInput as MpSpeed)) {
      throw new MpError(400, 'BAD_REQUEST', 'Tốc độ mô phỏng chỉ hỗ trợ 1, 4 hoặc 16.')
    }
    const speed = speedInput as MpSpeed
    const nowIso = this.now().toISOString()
    await Promise.all([
      this.store.updateRoom(room.id, {
        sharedSpeed: speed,
        sharedSpeedUpdatedBy: player.id,
        sharedSpeedUpdatedAt: nowIso,
      }),
      this.store.updatePlayer(player.id, { lastSeenAt: nowIso }),
    ])
    return { ok: true, sharedSpeed: speed }
  }

  async sendQuickChat(roomRef: string, rawToken: string | undefined, presetInput: unknown) {
    const { room, player } = await this.authenticate(roomRef, rawToken)
    if (player.status !== 'in_prison') {
      throw new MpError(409, 'CONFLICT', 'Chỉ phạm nhân đang thụ án mới có thể gửi Quick Chat.')
    }
    if (typeof presetInput !== 'string' || !Object.hasOwn(QUICK_CHAT_PRESETS, presetInput)) {
      throw new MpError(400, 'BAD_REQUEST', 'Mã Quick Chat không hợp lệ.')
    }
    const presetCode = presetInput as QuickChatCode
    await this.store.updatePlayer(player.id, { lastSeenAt: this.now().toISOString() })
    const message = await this.store.addMessage(room.id, player.id, presetCode)
    return { ok: true, messageId: message.id, presetCode: message.presetCode }
  }

  async chooseEvent(roomRef: string, rawToken: string | undefined, eventIdInput: unknown, choiceIndexInput: unknown) {
    return this.serializeTurn(roomRef, async id => {
      const { room, player } = await this.authenticate(id, rawToken)
      if (room.status !== 'playing') throw new MpError(409, 'CONFLICT', 'Phòng không ở trạng thái đang chơi.')
      const gs = ownedGameState(player)
      if (!gs || !gs.pendingEventId) throw new MpError(409, 'CONFLICT', 'Không có sự kiện nào đang chờ xử lý.')
      if (typeof eventIdInput !== 'string' || eventIdInput !== gs.pendingEventId) {
        throw new MpError(409, 'CONFLICT', 'Sự kiện không khớp với biến cố đang chờ.')
      }
      if (typeof choiceIndexInput !== 'number' || !Number.isInteger(choiceIndexInput) || choiceIndexInput < 0) {
        throw new MpError(400, 'BAD_REQUEST', 'Lựa chọn không hợp lệ.')
      }

      const catalog = await this.catalogStore.load()
      const event = (catalog.events as unknown as MpEventRaw[]).find(e => e.id === eventIdInput)
      if (!event) throw new MpError(404, 'NOT_FOUND', 'Không tìm thấy sự kiện.')
      const country = (catalog.countries as unknown as CatalogCountryRaw[]).find(c => c.id === room.countryId)
      const legalCostMultiplier = (country?.gameplayTuning as { legalCostMultiplier?: number } | undefined)?.legalCostMultiplier ?? 1

      let nextState: MpGameState
      let logText: string
      try {
        const res = resolveMpPlayerChoice(gs, event, choiceIndexInput, legalCostMultiplier)
        nextState = res.nextState
        logText = res.logText
      } catch (err) {
        throw new MpError(400, 'BAD_REQUEST', err instanceof Error ? err.message : 'Không xử lý được lựa chọn.')
      }

      const now = this.now()
      const newStatus = nextState.player.status
      const updated = await this.store.updatePlayer(player.id, {
        status: newStatus,
        respect: nextState.player.stats.respect,
        gangTier: nextState.player.flags.gangTier,
        solitaryMonths: nextState.player.flags.solitaryMonths,
        gameState: nextState,
        privateState: {
          stats: { ...nextState.player.stats },
          isSnitch: nextState.player.flags.isSnitch,
          isWrongful: nextState.player.flags.isWrongful,
          consequenceTags: [...nextState.player.consequenceTags],
          pendingEffects: nextState.pendingEffects.map(e => ({ ...e })),
        },
        ...(newStatus !== 'in_prison' ? { finalStats: { ...nextState.player.stats } } : {}),
        lastSeenAt: now.toISOString(),
      })
      if (newStatus !== 'in_prison') {
        await this.finalizeRoomAfterPlayerExit(room, updated, now)
      }

      return { ok: true, log: logText, myPrivate: toPrivatePlayerView(updated, now) }
    })
  }

  async buyItem(roomRef: string, rawToken: string | undefined, actionInput: unknown) {
    return this.serializeTurn(roomRef, async id => {
      const { room, player } = await this.authenticate(id, rawToken)
      if (room.status !== 'playing') throw new MpError(409, 'CONFLICT', 'Phòng không ở trạng thái đang chơi.')
      if (typeof actionInput !== 'string' || !(actionInput in MP_PURCHASES)) {
        throw new MpError(400, 'BAD_REQUEST', 'Mặt hàng chi tiêu không hợp lệ.')
      }
      const gs = ownedGameState(player) ?? this.rebuildFallbackGameState(room, player)
      const catalog = await this.catalogStore.load()
      const country = (catalog.countries as unknown as CatalogCountryRaw[]).find(c => c.id === room.countryId)
      const hasGangs = Boolean((country?.gameplayTuning as { features?: { hasGangs?: boolean } } | undefined)?.features?.hasGangs)

      let result: ReturnType<typeof applyMpPlayerPurchase>
      try {
        result = applyMpPlayerPurchase(gs, actionInput as MpPurchaseAction, hasGangs)
      } catch (err) {
        throw new MpError(400, 'BAD_REQUEST', err instanceof Error ? err.message : 'Không thể mua mặt hàng này.')
      }

      const now = this.now()
      const nextState = result.nextState
      const newStatus = nextState.player.status
      const updated = await this.store.updatePlayer(player.id, {
        status: newStatus,
        respect: nextState.player.stats.respect,
        gangTier: nextState.player.flags.gangTier,
        solitaryMonths: nextState.player.flags.solitaryMonths,
        gameState: nextState,
        privateState: {
          stats: { ...nextState.player.stats },
          isSnitch: nextState.player.flags.isSnitch,
          isWrongful: nextState.player.flags.isWrongful,
          consequenceTags: [...nextState.player.consequenceTags],
          pendingEffects: nextState.pendingEffects.map(e => ({ ...e })),
        },
        ...(newStatus !== 'in_prison' ? { finalStats: { ...nextState.player.stats } } : {}),
        lastSeenAt: now.toISOString(),
      })
      if (newStatus !== 'in_prison') {
        await this.finalizeRoomAfterPlayerExit(room, updated, now)
      }

      return {
        ok: true,
        caught: result.caught,
        scammed: result.scammed,
        outcomeNote: result.outcomeNote,
        myPrivate: toPrivatePlayerView(updated, now),
      }
    })
  }

  async voteKick(roomRef: string, rawToken: string | undefined, targetPlayerIdInput: unknown) {
    return this.serializeTurn(roomRef, id => this.castVote(id, rawToken, targetPlayerIdInput))
  }

  private async castVote(roomRef: string, rawToken: string | undefined, targetPlayerIdInput: unknown) {
    const { room, player } = await this.authenticate(roomRef, rawToken)
    if (typeof targetPlayerIdInput !== 'string' || !targetPlayerIdInput.trim()) {
      throw new MpError(400, 'BAD_REQUEST', 'Thiếu targetPlayerId.')
    }
    const targetPlayerId = targetPlayerIdInput.trim()
    if (targetPlayerId === player.id) {
      throw new MpError(400, 'BAD_REQUEST', 'Không thể tự vote kick chính mình.')
    }
    const target = await this.store.getPlayerById(targetPlayerId)
    if (!target || target.roomId !== room.id) {
      throw new MpError(404, 'NOT_FOUND', 'Không tìm thấy người chơi mục tiêu trong phòng.')
    }
    if (player.status !== 'in_prison' || target.status !== 'in_prison' || target.committedStance !== null) {
      throw new MpError(409, 'CONFLICT', 'Không thể bỏ phiếu cho lượt này.')
    }
    await this.store.updatePlayer(player.id, { lastSeenAt: this.now().toISOString() })
    const ballot = await this.store.addVotekick(room.id, targetPlayerId, player.id)
    if (!ballot) {
      throw new MpError(409, 'CONFLICT', 'Bạn đã bỏ phiếu cho người chơi này rồi.')
    }

    if (ballot.passed && (await this.store.getRoomById(room.id))?.status === 'playing') {
      await this.tryResolvePendingDilemma(room.id)
      const latestRoom = await this.store.getRoomById(room.id)
      if (latestRoom?.status === 'playing') {
        await this.resolveCommitted(latestRoom, player, player.committedStance ?? 'LAY_LOW', this.now())
      }
    }
    return { ok: true, targetPlayerId, ...ballot }
  }

  async submitDilemmaChoice(roomRef: string, rawToken: string | undefined, choiceIdInput: unknown) {
    return this.serializeTurn(roomRef, id => this.commitDilemmaChoice(id, rawToken, choiceIdInput))
  }

  private async commitDilemmaChoice(roomRef: string, rawToken: string | undefined, choiceIdInput: unknown) {
    const { room, player } = await this.authenticate(roomRef, rawToken)
    if (room.status !== 'playing') {
      throw new MpError(409, 'CONFLICT', 'Phòng hiện không ở trạng thái đang chơi.')
    }
    if (player.status !== 'in_prison') {
      throw new MpError(409, 'CONFLICT', 'Chỉ phạm nhân đang thụ án mới được bỏ phiếu biến cố.')
    }
    if (typeof choiceIdInput !== 'string' || !choiceIdInput.trim()) {
      throw new MpError(400, 'BAD_REQUEST', 'Lựa chọn biến cố không hợp lệ.')
    }
    const choiceId = choiceIdInput.trim()

    const players = await this.store.listPlayers(room.id)
    const active = players.filter(p => p.status === 'in_prison')
    if (active.length < 2) {
      throw new MpError(409, 'CONFLICT', 'Không đủ đồng phạm đang thụ án cho biến cố chung.')
    }

    const activeStates = active.map(a => ({
      record: a,
      state: ownedGameState(a) ?? this.rebuildFallbackGameState(room, a),
    }))
    const interrogationResolved =
      room.currentMonth > 0 || activeStates.every(s => Boolean(s.state.interrogationResolved))
    const allResolvedForMonth =
      room.currentMonth > 0 && activeStates.every(s => s.state.dilemmaMonthResolved === room.currentMonth)
    const template = allResolvedForMonth ? null : selectActiveMpDilemma(room.seed, room.currentMonth, interrogationResolved)
    if (!template) {
      throw new MpError(409, 'CONFLICT', 'Hiện không có biến cố chung nào đang chờ lựa chọn.')
    }
    if (!template.options.some(o => o.id === choiceId)) {
      throw new MpError(400, 'BAD_REQUEST', 'Phương án lựa chọn không tồn tại trong biến cố này.')
    }

    const myEntry = activeStates.find(s => s.record.id === player.id)!
    if (
      myEntry.state.dilemmaChoice &&
      myEntry.state.dilemmaChoice.dilemmaId === template.id &&
      myEntry.state.dilemmaChoice.month === room.currentMonth
    ) {
      throw new MpError(409, 'CONFLICT', 'Bạn đã chốt lựa chọn bí mật cho biến cố này.')
    }

    myEntry.state = structuredClone(myEntry.state)
    myEntry.state.dilemmaChoice = { dilemmaId: template.id, month: room.currentMonth, choiceId }
    const resolvedOutcome = await this.resolveStoryChoices(room, activeStates, template)
    if (!resolvedOutcome.resolved) {
      await this.store.writeStory(room, activeStates.map(({ record, state }) => ({ player: record, next: state })), false)
    }
    return {
      ok: true,
      dilemmaId: template.id,
      choiceId,
      resolved: resolvedOutcome.resolved,
      ...(resolvedOutcome.roomAlert ? { roomAlert: resolvedOutcome.roomAlert } : {}),
    }
  }

  private async tryResolvePendingDilemma(
    roomId: string,
  ): Promise<{ resolved: boolean; roomAlert?: string }> {
    const room = await this.store.getRoomById(roomId)
    if (!room || room.status !== 'playing') return { resolved: false }
    const players = await this.store.listPlayers(roomId)
    const active = players.filter(p => p.status === 'in_prison')
    if (active.length < 2) return { resolved: false }

    const activeStates = active.map(a => ({
      record: a,
      state: ownedGameState(a) ?? this.rebuildFallbackGameState(room, a),
    }))
    const interrogationResolved =
      room.currentMonth > 0 || activeStates.every(s => Boolean(s.state.interrogationResolved))
    const allResolvedForMonth =
      room.currentMonth > 0 && activeStates.every(s => s.state.dilemmaMonthResolved === room.currentMonth)
    const template = allResolvedForMonth ? null : selectActiveMpDilemma(room.seed, room.currentMonth, interrogationResolved)
    if (!template) return { resolved: false }

    return this.resolveStoryChoices(room, activeStates, template)
  }

  private async resolveStoryChoices(room: MpRoom, activeStates: { record: MpPlayerRecord; state: MpGameState }[],
    template: NonNullable<ReturnType<typeof selectActiveMpDilemma>>) {
    const readyEntries: Array<{ state: MpGameState; choiceId: string }> = []
    for (const { state } of activeStates) {
      if (
        state.dilemmaChoice &&
        state.dilemmaChoice.dilemmaId === template.id &&
        state.dilemmaChoice.month === room.currentMonth
      ) {
        readyEntries.push({ state, choiceId: state.dilemmaChoice.choiceId })
      } else {
        return { resolved: false }
      }
    }

    const { states, roomAlert } = resolveSharedMpDilemma(template.id, room.currentMonth, readyEntries)
    const changes = activeStates.map(({ record }) => ({ player: record, next: states.get(record.id)! }))
    await this.store.writeStory(room, changes, changes.filter(c => c.next.player.status === 'in_prison').length <= 1)
    return { resolved: true, roomAlert }
  }

  async transferInmateResource(
    roomRef: string,
    rawToken: string | undefined,
    targetPlayerIdInput: unknown,
    actionInput: unknown,
  ) {
    return this.serializeTurn(roomRef, id => this.executeInmateTransfer(id, rawToken, targetPlayerIdInput, actionInput))
  }

  private async executeInmateTransfer(
    roomRef: string,
    rawToken: string | undefined,
    targetPlayerIdInput: unknown,
    actionInput: unknown,
  ) {
    const { room, player } = await this.authenticate(roomRef, rawToken)
    if (room.status !== 'playing') {
      throw new MpError(409, 'CONFLICT', 'Phòng chơi không còn hoạt động.')
    }
    if (player.status !== 'in_prison') {
      throw new MpError(409, 'CONFLICT', 'Chỉ phạm nhân đang trong buồng mới có thể giao dịch nội bộ.')
    }
    if (typeof actionInput !== 'string' || !VALID_TRANSFERS.has(actionInput as MpTransferAction)) {
      throw new MpError(400, 'BAD_REQUEST', 'Hành động giao dịch ngầm không hợp lệ.')
    }
    if (typeof targetPlayerIdInput !== 'string' || !targetPlayerIdInput.trim()) {
      throw new MpError(400, 'BAD_REQUEST', 'Thiếu người nhận trong buồng.')
    }
    const targetId = targetPlayerIdInput.trim()
    if (targetId === player.id) {
      throw new MpError(400, 'BAD_REQUEST', 'Không thể thực hiện giao dịch với chính mình.')
    }

    const target = await this.store.getPlayerById(targetId)
    if (!target || target.roomId !== room.id || target.status !== 'in_prison') {
      throw new MpError(404, 'NOT_FOUND', 'Người chơi mục tiêu không còn ở trong buồng giam.')
    }

    const action = actionInput as MpTransferAction
    const actorState = ownedGameState(player) ?? this.rebuildFallbackGameState(room, player)
    const targetState = ownedGameState(target) ?? this.rebuildFallbackGameState(room, target)

    if (actorState.transferMonth === room.currentMonth) {
      throw new MpError(409, 'CONFLICT', 'Mỗi tháng chỉ được thực hiện 1 giao dịch ngầm trong buồng.')
    }
    if (action === 'GIFT_FUNDS' && actorState.player.stats.funds < 40) {
      throw new MpError(409, 'CONFLICT', 'Cần ít nhất 40 Funds để tuồn tiền nội bộ.')
    }
    if (action === 'SMUGGLE_MEDS' && actorState.player.stats.funds < 45) {
      throw new MpError(409, 'CONFLICT', 'Cần ít nhất 45 Funds để mua thuốc lậu cứu bạn cùng phòng.')
    }
    if (action === 'EXTORT_CELLMATE' && actorState.player.stats.respect < targetState.player.stats.respect + 10) {
      throw new MpError(409, 'CONFLICT', 'Uy tín của bạn phải cao hơn đối phương ít nhất 10 điểm mới trấn lột được.')
    }

    const { actor: nextActor, target: nextTarget, summary } = applyMpInmateTransfer(
      actorState,
      targetState,
      action,
      room.currentMonth,
    )
    await this.store.writeStory(room, [{ player, next: nextActor }, { player: target, next: nextTarget }], false)
    return { ok: true, action, targetPlayerId: target.id, summary }
  }

  async performOutsideAction(
    roomRef: string,
    rawToken: string | undefined,
    actionInput: unknown,
    targetPlayerIdInput: unknown,
  ) {
    return this.serializeTurn(roomRef, id => this.executeOutsideAction(id, rawToken, actionInput, targetPlayerIdInput))
  }

  private async executeOutsideAction(
    roomRef: string,
    rawToken: string | undefined,
    actionInput: unknown,
    targetPlayerIdInput: unknown,
  ) {
    const { room, player } = await this.authenticate(roomRef, rawToken)
    if (room.status !== 'playing') {
      throw new MpError(409, 'CONFLICT', 'Phòng chơi không còn hoạt động.')
    }
    if (player.status !== 'released' && player.status !== 'escaped') {
      throw new MpError(409, 'CONFLICT', 'Chỉ đồng phạm đã mãn hạn hoặc vượt ngục thành công mới dùng được bảng Chân rết ngoài đời.')
    }
    if (typeof actionInput !== 'string' || !VALID_OUTSIDE_ACTIONS.has(actionInput as MpOutsideAction)) {
      throw new MpError(400, 'BAD_REQUEST', 'Hành động hậu phương không hợp lệ.')
    }
    const action = actionInput as MpOutsideAction
    const players = await this.store.listPlayers(room.id)
    const active = players.filter(p => p.status === 'in_prison')
    if (active.length < 2) {
      throw new MpError(409, 'CONFLICT', 'Phòng đã sắp khép lại, không còn đủ người trong trại.')
    }

    const actorState = ownedGameState(player) ?? this.rebuildFallbackGameState(room, player)
    if (actorState.outsideActionMonth === room.currentMonth) {
      throw new MpError(409, 'CONFLICT', 'Bạn đã thực hiện 1 hành động hậu phương trong tháng này rồi.')
    }
    if (action === 'SEND_CARE_PACK' && actorState.player.stats.funds < 30) {
      throw new MpError(409, 'CONFLICT', 'Cần ít nhất 30 Funds để gửi gói tiếp tế vào trại.')
    }

    let targetId: string | null = null
    if (action !== 'RAID_STASH') {
      if (typeof targetPlayerIdInput !== 'string' || !targetPlayerIdInput.trim()) {
        throw new MpError(400, 'BAD_REQUEST', 'Cần chọn đồng phạm đang trong trại để gửi vào.')
      }
      targetId = targetPlayerIdInput.trim()
      if (!active.some(a => a.id === targetId)) {
        throw new MpError(404, 'NOT_FOUND', 'Người nhận không còn đang thụ án trong buồng.')
      }
    }

    const activeStates = active.map(a => ownedGameState(a) ?? this.rebuildFallbackGameState(room, a))
    const { actor: nextActor, updatedActives, roomAlert } = applyMpOutsideAction(
      actorState,
      activeStates,
      targetId,
      action,
      room.currentMonth,
    )
    const changes = [{ player, next: nextActor }]
    for (const inmate of active) {
      const next = updatedActives.get(inmate.id)
      if (next) changes.push({ player: inmate, next })
    }
    await this.store.writeStory(room, changes, false)
    return { ok: true, action, roomAlert }
  }
}
