import assert from 'node:assert/strict'
import test from 'node:test'
import { Sha256TokenHasher } from '../src/adapters/out/sha256TokenHasher.js'
import {
  readSupabaseConfigFromEnv,
  SupabaseMultiplayerStore,
} from '../src/adapters/out/supabaseMultiplayerStore.js'
import {
  buildInitialMpGameState,
  calculateSharedReputationDelta,
  calculateSharedStanceBonus,
  resolveMpPlayerMonth,
} from '../src/domain/mpTurnEngine.js'
import {
  computePresenceStatus,
  toHealthBand,
  toPublicPlayerView,
  toRoomStateView,
  type MpPlayerRecord,
  type MpRoom,
} from '../src/domain/multiplayer.js'

function makePlayer(overrides: Partial<MpPlayerRecord> = {}): MpPlayerRecord {
  return {
    id: 'player-a',
    roomId: 'room-1',
    displayName: 'Nguyễn Văn A',
    playerTokenHash: 'secret-token-hash-a',
    currentMonth: 3,
    status: 'in_prison',
    respect: 42,
    gangTier: 1,
    solitaryMonths: 0,
    intendedStance: 'HARD_LABOR',
    committedStance: null,
    committedAt: null,
    privateState: {
      stats: { health: 74, sanity: 58, rehab: 66, respect: 42, funds: 315 },
      isSnitch: true,
      isWrongful: false,
      consequenceTags: ['SNITCH_KNOWN', 'GOOD_CONDUCT'],
      pendingEffects: [{ triggerMonth: 4, stats: { funds: 50 } }],
    },
    finalStats: null,
    isOnline: true,
    lastSeenAt: '2026-12-17T07:00:00.000Z',
    kickedAt: null,
    kickedBy: null,
    joinedAt: '2026-12-17T06:50:00.000Z',
    updatedAt: '2026-12-17T07:00:00.000Z',
    ...overrides,
  }
}

function makeRoom(): MpRoom {
  return {
    id: 'room-1',
    roomCode: 'AB12CD',
    seed: 'VN-2026-MP01',
    countryId: 'VN',
    crimeId: 'FRAUD',
    sentenceTotal: 72,
    initialStats: { health: 75, sanity: 70, rehab: 55, respect: 20, funds: 400 },
    familySupport: 2,
    hostPlayerId: 'player-a',
    currentMonth: 3,
    status: 'playing',
    maxPlayers: 3,
    sharedSpeed: 4,
    sharedSpeedUpdatedBy: 'player-a',
    sharedSpeedUpdatedAt: '2026-12-17T07:00:00.000Z',
    currentTurnStartedAt: '2026-12-17T06:59:00.000Z',
    createdAt: '2026-12-17T06:50:00.000Z',
    startedAt: '2026-12-17T06:55:00.000Z',
    finishedAt: null,
  }
}

test('toHealthBand maps numeric health into privacy-safe text bands', () => {
  assert.equal(toHealthBand(85), 'khỏe')
  assert.equal(toHealthBand(69), 'mệt')
  assert.equal(toHealthBand(44), 'yếu')
  assert.equal(toHealthBand(24), 'nguy kịch')
})

test('Public/Private DTO hides isSnitch, funds, sanity, rehab, tags, and numeric health from other players', () => {
  const playerA = makePlayer({ id: 'player-a', displayName: 'Phạm nhân A' })
  const playerB = makePlayer({
    id: 'player-b',
    displayName: 'Phạm nhân B',
    playerTokenHash: 'secret-token-hash-b',
    privateState: {
      stats: { health: 38, sanity: 40, rehab: 30, respect: 55, funds: 90 },
      isSnitch: false,
      isWrongful: true,
      consequenceTags: ['VIOLENT_REPUTATION'],
      pendingEffects: [],
    },
  })

  const pubA = toPublicPlayerView(playerA)
  assert.equal(pubA.health, 'khỏe')
  assert.equal('stats' in pubA, false)
  assert.equal('isSnitch' in pubA, false)
  assert.equal('funds' in pubA, false)
  assert.equal('playerTokenHash' in pubA, false)

  // Viewer is playerB: receives self=PrivatePlayerView(B) and players=[PublicPlayerView(A), PublicPlayerView(B)]
  const viewForB = toRoomStateView(makeRoom(), [playerA, playerB], [], 'player-b')
  assert.equal(viewForB.mpVersion, '2.5-mp-alpha')
  assert.equal(viewForB.self?.id, 'player-b')
  assert.equal(viewForB.self?.stats.funds, 90)
  assert.equal(viewForB.self?.isWrongful, true)

  const serialized = JSON.stringify({ self: viewForB.self, players: viewForB.players })
  assert.equal(serialized.includes('secret-token-hash-a'), false)
  assert.equal(serialized.includes('SNITCH_KNOWN'), false)
  assert.equal(serialized.includes('315'), false) // playerA funds must not leak
  assert.equal(serialized.includes('isSnitch":true'), false) // playerA isSnitch=true must not leak
})

test('readSupabaseConfigFromEnv validates required env vars', () => {
  assert.throws(() => readSupabaseConfigFromEnv({}), /SUPABASE_URL/)
  const cfg = readSupabaseConfigFromEnv({
    SUPABASE_URL: 'https://demo.supabase.co/',
    SUPABASE_SECRET_KEY: 'sb_secret_test',
  })
  assert.deepEqual(cfg, { url: 'https://demo.supabase.co', secretKey: 'sb_secret_test' })
})

test('SupabaseMultiplayerStore sends auth headers and maps room/player/quickchat/votekick rows', async () => {
  const calls: Array<{ url: string; method: string; apikey: string | null; auth: string | null; body: string | null }> = []

  const mockFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers)
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      apikey: headers.get('apikey'),
      auth: headers.get('Authorization'),
      body: typeof init?.body === 'string' ? init.body : null,
    })

    const url = String(input)
    if (url.endsWith('/rest/v1/mp_rooms') && init?.method === 'POST') {
      return new Response(
        JSON.stringify([
          {
            id: 'room-1',
            room_code: 'AB12CD',
            seed: 'VN-2026-MP01',
            country_id: 'VN',
            crime_id: 'FRAUD',
            sentence_total: 72,
            initial_stats: { health: 75, sanity: 70, rehab: 55, respect: 20, funds: 400 },
            family_support: 2,
            host_player_id: null,
            current_month: 0,
            status: 'lobby',
            max_players: 3,
            shared_speed: 1,
            shared_speed_updated_by: null,
            shared_speed_updated_at: null,
            current_turn_started_at: null,
            created_at: '2026-12-17T07:00:00.000Z',
            started_at: null,
            finished_at: null,
          },
        ]),
        { status: 201 },
      )
    }

    if (url.endsWith('/rest/v1/mp_messages') && init?.method === 'POST') {
      return new Response(
        JSON.stringify([
          {
            id: 'msg-1',
            room_id: 'room-1',
            player_id: 'player-a',
            preset_code: 'COME_HARD_LABOR',
            created_at: '2026-12-17T07:01:00.000Z',
          },
        ]),
        { status: 201 },
      )
    }

    return new Response(JSON.stringify([]), { status: 200 })
  }

  const store = new SupabaseMultiplayerStore({
    url: 'https://demo.supabase.co',
    secretKey: 'sb_secret_mock',
    fetchImpl: mockFetch,
  })

  const room = await store.createRoom({
    roomCode: 'AB12CD',
    seed: 'VN-2026-MP01',
    countryId: 'VN',
    crimeId: 'FRAUD',
    sentenceTotal: 72,
    initialStats: { health: 75, sanity: 70, rehab: 55, respect: 20, funds: 400 },
    familySupport: 2,
  })
  assert.equal(room.roomCode, 'AB12CD')
  assert.equal(room.sharedSpeed, 1)

  const msg = await store.addMessage('room-1', 'player-a', 'COME_HARD_LABOR')
  assert.equal(msg.presetCode, 'COME_HARD_LABOR')
  assert.equal(msg.text, 'Cùng HARD_LABOR nhé?')

  assert.equal(calls.length, 2)
  assert.equal(calls[0].apikey, 'sb_secret_mock')
  assert.equal(calls[0].auth, 'Bearer sb_secret_mock')
})

test('Sha256TokenHasher verifies valid playerToken against player_token_hash and rejects invalid tokens', () => {
  const hasher = new Sha256TokenHasher()
  const rawToken = 'mp-token-7f9b2c1a-4d5e-4a1b-9c2d-001122334455'
  const storedHash = hasher.hash(rawToken)

  assert.notEqual(storedHash, rawToken)
  assert.equal(storedHash.length, 64)
  assert.equal(hasher.verify(storedHash, rawToken), true)
  assert.equal(hasher.verify(storedHash, 'wrong-token'), false)
  assert.equal(hasher.verify(storedHash, ''), false)
})

test('computePresenceStatus classifies active (<120s), idle (120-299s), and offline (>=300s)', () => {
  const now = new Date('2026-12-17T08:10:00.000Z')
  const secAgo = (sec: number) => new Date(now.getTime() - sec * 1000)

  assert.equal(computePresenceStatus(secAgo(0), now), 'active')
  assert.equal(computePresenceStatus(secAgo(60), now), 'active')
  assert.equal(computePresenceStatus(secAgo(119), now), 'active')
  assert.equal(computePresenceStatus(secAgo(120), now), 'idle')
  assert.equal(computePresenceStatus(secAgo(299), now), 'idle')
  assert.equal(computePresenceStatus(secAgo(300), now), 'offline')
  assert.equal(computePresenceStatus(secAgo(600), now), 'offline')
  assert.equal(computePresenceStatus('not-a-date', now), 'offline')
})

test('buildInitialMpGameState derives distinct per-player RNG seeds and resolves deterministically', () => {
  const s1 = buildInitialMpGameState({
    roomSeed: 'VN-2026-ROOM',
    playerId: 'player-a',
    displayName: 'A',
    countryId: 'VN',
    crimeId: 'FRAUD',
    sentenceTotal: 60,
    initialStats: { health: 75, sanity: 70, rehab: 55, respect: 20, funds: 400 },
    familySupport: 2,
    gangTier: 0,
    isWrongful: false,
  })
  const s2 = buildInitialMpGameState({
    roomSeed: 'VN-2026-ROOM',
    playerId: 'player-b',
    displayName: 'B',
    countryId: 'VN',
    crimeId: 'FRAUD',
    sentenceTotal: 60,
    initialStats: { health: 75, sanity: 70, rehab: 55, respect: 20, funds: 400 },
    familySupport: 2,
    gangTier: 0,
    isWrongful: false,
  })
  assert.notEqual(s1.rngState.seed, s2.rngState.seed)

  const next1 = resolveMpPlayerMonth(s1, 'HARD_LABOR', { monthlyDecay: { health: -1, sanity: -1 } })
  const next1Replay = resolveMpPlayerMonth(s1, 'HARD_LABOR', { monthlyDecay: { health: -1, sanity: -1 } })
  assert.deepEqual(next1, next1Replay)
  assert.equal(next1.currentMonth, 1)
  assert.equal(next1.player.sentenceRemaining, 59)
  assert.equal(next1.player.stats.funds, 425) // +15 HARD_LABOR +10 familySupport(2)
})

test('mpTurnEngine parity: core stance, rehab/respect >70 suppression, peacemaker, and SV -1.5 decay match v2.4-alpha', () => {
  // 1. Rehab > 70 suppresses Respect gains by 50%
  const highRehab = buildInitialMpGameState({
    roomSeed: 'PARITY-1',
    playerId: 'p1',
    displayName: 'P1',
    countryId: 'VN',
    crimeId: 'FRAUD',
    sentenceTotal: 60,
    initialStats: { health: 80, sanity: 70, rehab: 75, respect: 40, funds: 100 },
    familySupport: 0,
    gangTier: 0,
    isWrongful: false,
  })
  const afterSoc = resolveMpPlayerMonth(highRehab, 'SOCIALIZE', { monthlyDecay: { health: -1, sanity: -1 } })
  assert.equal(afterSoc.player.stats.respect, 41.5) // +3 * 0.5 = +1.5

  // 2. Peacemaker (respect >= 60 && rehab >= 60) grants +2 rehab/month
  const peacemaker = buildInitialMpGameState({
    roomSeed: 'PARITY-2',
    playerId: 'p2',
    displayName: 'P2',
    countryId: 'NO',
    crimeId: 'FRAUD',
    sentenceTotal: 60,
    initialStats: { health: 80, sanity: 70, rehab: 65, respect: 65, funds: 100 },
    familySupport: 0,
    gangTier: 0,
    isWrongful: false,
  })
  const afterLay = resolveMpPlayerMonth(peacemaker, 'LAY_LOW', { monthlyDecay: { health: 1, sanity: 1 } })
  assert.equal(afterLay.player.stats.rehab, 68) // +1 LAY_LOW + 2 peacemaker

  // 3. SV -1.5/-1.5 monthlyDecay applied cleanly
  const svState = buildInitialMpGameState({
    roomSeed: 'PARITY-3',
    playerId: 'p3',
    displayName: 'P3',
    countryId: 'SV',
    crimeId: 'FRAUD',
    sentenceTotal: 60,
    initialStats: { health: 75, sanity: 70, rehab: 55, respect: 20, funds: 100 },
    familySupport: 0,
    gangTier: 0,
    isWrongful: false,
  })
  const afterSv = resolveMpPlayerMonth(svState, 'LAY_LOW', { monthlyDecay: { health: -1.5, sanity: -1.5 } })
  assert.equal(afterSv.player.stats.health, 73.5)
  assert.equal(afterSv.player.stats.sanity, 69.5) // +1 LAY_LOW - 1.5 decay
})

test('calculateSharedStanceBonus covers all 4 stances, mix, solo, and uncommitted cases', () => {
  assert.deepEqual(
    calculateSharedStanceBonus([
      { status: 'in_prison', committedStance: 'HARD_LABOR' },
      { status: 'in_prison', committedStance: 'HARD_LABOR' },
      { status: 'in_prison', committedStance: 'HARD_LABOR' },
    ]),
    { stance: 'HARD_LABOR', bonusType: 'funds', bonusAmount: 4 },
  )
  assert.deepEqual(
    calculateSharedStanceBonus([
      { status: 'in_prison', committedStance: 'TRAIN_STUDY' },
      { status: 'in_prison', committedStance: 'TRAIN_STUDY' },
      { status: 'in_prison', committedStance: 'TRAIN_STUDY' },
    ]),
    { stance: 'TRAIN_STUDY', bonusType: 'health', bonusAmount: 1 },
  )
  assert.deepEqual(
    calculateSharedStanceBonus([
      { status: 'in_prison', committedStance: 'SOCIALIZE' },
      { status: 'in_prison', committedStance: 'SOCIALIZE' },
      { status: 'in_prison', committedStance: 'SOCIALIZE' },
    ]),
    { stance: 'SOCIALIZE', bonusType: 'respect', bonusAmount: 1 },
  )
  assert.deepEqual(
    calculateSharedStanceBonus([
      { status: 'in_prison', committedStance: 'LAY_LOW' },
      { status: 'in_prison', committedStance: 'LAY_LOW' },
      { status: 'in_prison', committedStance: 'LAY_LOW' },
    ]),
    { stance: 'LAY_LOW', bonusType: 'sanity', bonusAmount: 1 },
  )
  // Mix -> null
  assert.equal(
    calculateSharedStanceBonus([
      { status: 'in_prison', committedStance: 'HARD_LABOR' },
      { status: 'in_prison', committedStance: 'HARD_LABOR' },
      { status: 'in_prison', committedStance: 'TRAIN_STUDY' },
    ]),
    null,
  )
  // 2/2 active + 1 kicked -> bonus
  assert.deepEqual(
    calculateSharedStanceBonus([
      { status: 'in_prison', committedStance: 'HARD_LABOR' },
      { status: 'in_prison', committedStance: 'HARD_LABOR' },
      { status: 'kicked', committedStance: null },
    ]),
    { stance: 'HARD_LABOR', bonusType: 'funds', bonusAmount: 4 },
  )
  // Solo or 0 -> null
  assert.equal(calculateSharedStanceBonus([{ status: 'in_prison', committedStance: 'HARD_LABOR' }]), null)
  assert.equal(calculateSharedStanceBonus([]), null)
  assert.equal(
    calculateSharedStanceBonus([
      { status: 'in_prison', committedStance: null },
      { status: 'in_prison', committedStance: null },
    ]),
    null,
  )
})

test('calculateSharedReputationDelta handles exact boundaries (60 and 25) and solo mode', () => {
  assert.equal(
    calculateSharedReputationDelta([
      { status: 'in_prison', respect: 60 },
      { status: 'in_prison', respect: 60 },
      { status: 'in_prison', respect: 60 },
    ]),
    1,
  )
  assert.equal(
    calculateSharedReputationDelta([
      { status: 'in_prison', respect: 60 },
      { status: 'in_prison', respect: 60 },
      { status: 'in_prison', respect: 59.9 },
    ]),
    0,
  )
  assert.equal(
    calculateSharedReputationDelta([
      { status: 'in_prison', respect: 25 },
      { status: 'in_prison', respect: 25 },
      { status: 'in_prison', respect: 25 },
    ]),
    -1,
  )
  assert.equal(
    calculateSharedReputationDelta([
      { status: 'in_prison', respect: 25 },
      { status: 'in_prison', respect: 25 },
      { status: 'in_prison', respect: 25.1 },
    ]),
    0,
  )
  assert.equal(calculateSharedReputationDelta([{ status: 'in_prison', respect: 90 }]), 0)
})

test('resolveMpPlayerMonth preserves backward compat when context is omitted and stacks SOCIALIZE +5 respect', () => {
  const base = buildInitialMpGameState({
    roomSeed: 'COMPAT-1',
    playerId: 'p1',
    displayName: 'P1',
    countryId: 'VN',
    crimeId: 'FRAUD',
    sentenceTotal: 60,
    initialStats: { health: 80, sanity: 70, rehab: 50, respect: 40, funds: 100 },
    familySupport: 0,
    gangTier: 0,
    isWrongful: false,
  })
  const tuning = { monthlyDecay: { health: -1, sanity: -1 } }

  const m1 = resolveMpPlayerMonth(base, 'HARD_LABOR', tuning)
  const m2 = resolveMpPlayerMonth(base, 'HARD_LABOR', tuning, { sharedBonus: null, sharedReputationDelta: 0 })
  assert.deepEqual(m1, m2)

  // SOCIALIZE (+3) + Shared Stance (+1) + Shared Rep (+1) = +5 respect
  const soc = resolveMpPlayerMonth(base, 'SOCIALIZE', tuning, {
    sharedBonus: { stance: 'SOCIALIZE', bonusType: 'respect', bonusAmount: 1 },
    sharedReputationDelta: 1,
  })
  assert.equal(soc.player.stats.respect, 45)
})

test('mpTurnEngine parity fixes: TRAIN_STUDY low-funds +1 health, SOCIALIZE no-debt, solitary blocks sharedBonus', () => {
  const tuning = { monthlyDecay: { health: -1, sanity: -1 } }
  const broke = buildInitialMpGameState({
    roomSeed: 'AUDIT-MP-1',
    playerId: 'p1',
    displayName: 'P1',
    countryId: 'VN',
    crimeId: 'FRAUD',
    sentenceTotal: 60,
    initialStats: { health: 60, sanity: 60, rehab: 50, respect: 40, funds: 5 },
    familySupport: 0,
    gangTier: 0,
    isWrongful: false,
  })

  // TRAIN_STUDY with funds < 10: +1 health stance -1 decay = 60
  const trained = resolveMpPlayerMonth(broke, 'TRAIN_STUDY', tuning)
  assert.equal(trained.player.stats.health, 60)
  assert.equal(trained.player.stats.funds, 5)

  // SOCIALIZE with funds < 10: no negative funds, +1 respect
  const socialized = resolveMpPlayerMonth(broke, 'SOCIALIZE', tuning)
  assert.equal(socialized.player.stats.funds, 5)
  assert.equal(socialized.player.stats.respect, 41)

  // Solitary confinement skips sharedBonus
  const sol = structuredClone(broke)
  sol.player.flags.solitaryMonths = 2
  const resolvedSol = resolveMpPlayerMonth(sol, 'HARD_LABOR', tuning, {
    sharedBonus: { stance: 'HARD_LABOR', bonusType: 'funds', bonusAmount: 4 },
  })
  assert.equal(resolvedSol.player.stats.funds, 5)
})

test('mpTurnEngine runs 12-month sentence review consuming lawyerBonus and keeps up to 60 eventLog entries', () => {
  const base = buildInitialMpGameState({
    roomSeed: 'REVIEW-MP-1',
    playerId: 'p1',
    displayName: 'P1',
    countryId: 'VN',
    crimeId: 'FRAUD',
    sentenceTotal: 24,
    initialStats: { health: 90, sanity: 90, rehab: 95, respect: 40, funds: 200 },
    familySupport: 2,
    gangTier: 0,
    isWrongful: false,
  })
  base.player.served = 11
  base.player.sentenceRemaining = 13
  base.player.lawyerBonus = 0.15
  base.eventLog = Array.from({ length: 45 }, (_, i) => ({ month: i, title: 'Old', text: `Log ${i}` }))

  const next = resolveMpPlayerMonth(base, 'LAY_LOW', {
    monthlyDecay: { health: -1, sanity: -1 },
    sentenceReviewMod: 1.5,
    minSentenceRatioForReview: 0.33,
  })
  assert.equal(next.player.lawyerBonus, 0)
  assert.ok(next.eventLog.some(e => e.title === 'Xét giảm án định kỳ'))
  assert.ok(next.eventLog.length >= 46, `Expected >30 logs retained, got ${next.eventLog.length}`)
})
