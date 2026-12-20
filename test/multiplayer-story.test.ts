import type { MpStance } from '../src/domain/multiplayer.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApi } from '../src/adapters/in/http.js'
import { FileCatalogStore } from '../src/adapters/out/fileCatalogStore.js'
import { FileSaveStore } from '../src/adapters/out/fileSaveStore.js'
import { Sha256TokenHasher } from '../src/adapters/out/sha256TokenHasher.js'
import { SupabaseMultiplayerStore } from '../src/adapters/out/supabaseMultiplayerStore.js'
import { GameApiService } from '../src/application/gameApiService.js'
import { MpError, MultiplayerService } from '../src/application/multiplayerService.js'
import type {
  AddMpPlayerInput,
  CreateMpRoomInput,
  MultiplayerStore,
  UpdateMpPlayerPatch,
  UpdateMpRoomPatch,
} from '../src/application/ports/multiplayerStore.js'
import {
  buildInitialMpGameState,
  hashSeedToUint32,
  resolveMpPlayerMonth,
  resolveSharedMpDilemma,
  selectActiveMpDilemma,
  type MpGameState,
} from '../src/domain/mpTurnEngine.js'
import {
  QUICK_CHAT_PRESETS,
  type MpMessage,
  type MpPlayerRecord,
  type MpRoom,
  type MpVotekick,
  type QuickChatCode,
} from '../src/domain/multiplayer.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const dataDir = join(__dirname, '..', 'data')

const PUBLIC_PLAYER_KEYS = [
  'id',
  'name',
  'currentMonth',
  'status',
  'health',
  'respect',
  'gangTier',
  'solitaryMonths',
  'intendedStance',
  'committedStance',
  'lastSeenAt',
  'presenceStatus',
].sort()

class StoryInMemoryMpStore implements MultiplayerStore {
  async writeTurn(room: MpRoom, roster: MpPlayerRecord[], actorId: string, stance: MpStance, changes: import('../src/application/ports/multiplayerStore.js').StoryWrite[], finish: boolean, now: string) {
    if (!changes.length) {
      await this.updatePlayer(actorId, { committedStance: stance, intendedStance: stance, committedAt: now, lastSeenAt: now })
      return
    }
    await this.writeStory(room, changes, finish)
    for (const p of roster) await this.updatePlayer(p.id, { currentMonth: room.currentMonth + 1, committedAt: null, intendedStance: null, committedStance: null })
    await this.updateRoom(room.id, { currentMonth: room.currentMonth + 1, currentTurnStartedAt: now })
  }
  async writeStory(room: MpRoom, changes: import('../src/application/ports/multiplayerStore.js').StoryWrite[], finish: boolean) {
    for (const { player, next } of changes) {
      const p = next.player
      await this.updatePlayer(player.id, { status: p.status, respect: p.stats.respect, gameState: next,
        solitaryMonths: p.flags.solitaryMonths, gangTier: p.flags.gangTier,
        privateState: { stats: p.stats, consequenceTags: p.consequenceTags, pendingEffects: next.pendingEffects,
          isWrongful: p.flags.isWrongful, isSnitch: p.flags.isSnitch },
        ...(p.status !== 'in_prison' ? { finalStats: p.stats, committedStance: null, intendedStance: null, committedAt: null } : {}),
      })
    }
    if (finish) await this.updateRoom(room.id, { status: 'finished', finishedAt: new Date().toISOString() })
  }
  rooms = new Map<string, MpRoom>()
  players = new Map<string, MpPlayerRecord>()
  messages: MpMessage[] = []
  votekicks: MpVotekick[] = []

  async createRoom(input: CreateMpRoomInput): Promise<MpRoom> {
    const now = new Date().toISOString()
    const room: MpRoom = {
      id: randomUUID(),
      roomCode: input.roomCode,
      seed: input.seed,
      countryId: input.countryId,
      crimeId: input.crimeId,
      sentenceTotal: input.sentenceTotal,
      initialStats: { ...input.initialStats },
      familySupport: input.familySupport,
      hostPlayerId: null,
      currentMonth: 0,
      status: 'lobby',
      maxPlayers: 3,
      sharedSpeed: 1,
      sharedSpeedUpdatedBy: null,
      sharedSpeedUpdatedAt: null,
      currentTurnStartedAt: null,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
    }
    this.rooms.set(room.id, room)
    return structuredClone(room)
  }

  async getRoomById(roomId: string): Promise<MpRoom | null> {
    const r = this.rooms.get(roomId)
    return r ? structuredClone(r) : null
  }

  async getRoomByCode(roomCode: string): Promise<MpRoom | null> {
    for (const r of this.rooms.values()) {
      if (r.roomCode === roomCode) return structuredClone(r)
    }
    return null
  }

  async updateRoom(roomId: string, patch: UpdateMpRoomPatch): Promise<MpRoom> {
    const room = this.rooms.get(roomId)
    if (!room) throw new Error('Room not found')
    Object.assign(room, patch)
    return structuredClone(room)
  }

  async addPlayer(input: AddMpPlayerInput): Promise<MpPlayerRecord> {
    const now = new Date().toISOString()
    const player: MpPlayerRecord = {
      id: input.id ?? randomUUID(),
      roomId: input.roomId,
      displayName: input.displayName,
      playerTokenHash: input.playerTokenHash,
      currentMonth: 0,
      status: 'in_prison',
      respect: input.respect,
      gangTier: input.gangTier,
      solitaryMonths: 0,
      intendedStance: null,
      committedStance: null,
      committedAt: null,
      privateState: structuredClone(input.privateState),
      gameState: input.gameState ? structuredClone(input.gameState) : null,
      finalStats: null,
      isOnline: true,
      lastSeenAt: now,
      kickedAt: null,
      kickedBy: null,
      joinedAt: now,
      updatedAt: now,
    }
    this.players.set(player.id, player)
    return structuredClone(player)
  }

  async listPlayers(roomId: string): Promise<MpPlayerRecord[]> {
    return [...this.players.values()].filter(p => p.roomId === roomId).map(p => structuredClone(p))
  }

  async getPlayerById(playerId: string): Promise<MpPlayerRecord | null> {
    const p = this.players.get(playerId)
    return p ? structuredClone(p) : null
  }

  async getPlayerByRoomAndTokenHash(roomId: string, tokenHash: string): Promise<MpPlayerRecord | null> {
    for (const p of this.players.values()) {
      if (p.roomId === roomId && p.playerTokenHash === tokenHash) return structuredClone(p)
    }
    return null
  }

  async countPlayersByRoom(roomId: string): Promise<number> {
    let count = 0
    for (const p of this.players.values()) {
      if (p.roomId === roomId) count++
    }
    return count
  }

  async updatePlayer(playerId: string, patch: UpdateMpPlayerPatch): Promise<MpPlayerRecord> {
    const p = this.players.get(playerId)
    if (!p) throw new Error('Player not found')
    Object.assign(p, patch, { updatedAt: new Date().toISOString() })
    return structuredClone(p)
  }

  async addMessage(roomId: string, playerId: string, presetCode: QuickChatCode): Promise<MpMessage> {
    const msg: MpMessage = {
      id: randomUUID(),
      roomId,
      playerId,
      presetCode,
      text: QUICK_CHAT_PRESETS[presetCode],
      createdAt: new Date().toISOString(),
    }
    this.messages.push(msg)
    return structuredClone(msg)
  }

  async listMessages(roomId: string, limit = 20): Promise<MpMessage[]> {
    return this.messages
      .filter(m => m.roomId === roomId)
      .slice(-limit)
      .map(m => structuredClone(m))
  }

  async addVotekick(roomId: string, targetPlayerId: string, voterId: string) {
    if (this.votekicks.some(v => v.roomId === roomId && v.targetPlayerId === targetPlayerId && v.voterId === voterId)) {
      return null
    }
    const vk: MpVotekick = {
      id: randomUUID(),
      roomId,
      targetPlayerId,
      voterId,
      result: 'pending',
      createdAt: new Date().toISOString(),
    }
    this.votekicks.push(vk)
    const active = [...this.players.values()].filter(p => p.roomId === roomId && p.status === 'in_prison')
    const needed = Math.max(1, Math.min(active.length - 1, Math.ceil((active.length * 2) / 3)))
    const ballots = this.votekicks.filter(v => v.targetPlayerId === targetPlayerId && active.some(p => p.id === v.voterId))
    if (ballots.length >= needed) {
      const target = this.players.get(targetPlayerId)!
      target.status = 'kicked'
      target.kickedAt = vk.createdAt
      target.finalStats = { ...target.privateState.stats }
      if (active.length === 2) this.rooms.get(roomId)!.status = 'finished'
    }
    return { votes: ballots.length, needed, passed: ballots.length >= needed }
  }

  async listVotekicks(roomId: string): Promise<MpVotekick[]> {
    return this.votekicks.filter(v => v.roomId === roomId).map(v => structuredClone(v))
  }

  async deleteLobbyRoom(roomId: string): Promise<void> {
    this.rooms.delete(roomId)
    for (const p of this.players.values()) if (p.roomId === roomId) this.players.delete(p.id)
  }

  async deleteLobbyPlayer(roomId: string, playerId: string): Promise<void> {
    if (this.players.get(playerId)?.roomId === roomId) this.players.delete(playerId)
  }
}

async function startStoryTestServer(rngVal = 0.25) {
  const store = new StoryInMemoryMpStore()
  const catalogStore = new FileCatalogStore(dataDir)
  const tokenHasher = new Sha256TokenHasher()
  const gameService = new GameApiService(catalogStore, new FileSaveStore(join(__dirname, '..', '.tmp-saves-story')), tokenHasher)
  let seq = 0
  const mpService = new MultiplayerService(store, catalogStore, tokenHasher, {
    rng: () => rngVal,
    now: () => new Date('2026-12-19T10:00:00.000Z'),
    randomUuid: () => `story-uuid-${++seq}-${randomUUID()}`,
  })
  const server = createApi(gameService, { multiplayerService: mpService })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { server, baseUrl: `http://127.0.0.1:${port}`, store }
}

async function createPlayingRoom3(baseUrl: string) {
  const createRes = await fetch(`${baseUrl}/api/mp/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hostName: 'Alice' }),
  })
  const a = ((await createRes.json()) as { data: { room: MpRoom; me: { id: string; name: string; playerToken: string } } }).data
  const bRes = await fetch(`${baseUrl}/api/mp/rooms/${a.room.id}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ playerName: 'Bob' }),
  })
  const b = ((await bRes.json()) as { data: { room: MpRoom; me: { id: string; name: string; playerToken: string } } }).data
  const cRes = await fetch(`${baseUrl}/api/mp/rooms/${a.room.id}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ playerName: 'Charlie' }),
  })
  const c = ((await cRes.json()) as { data: { room: MpRoom; me: { id: string; name: string; playerToken: string } } }).data
  return { room: c.room, a: a.me, b: b.me, c: c.me }
}

for (const action of ['dilemma', 'transfer', 'outside'] as const) {
  test(`atomic ${action}: failed write can be retried, successful write cannot be replayed`, async t => {
    const { store, server, baseUrl } = await startStoryTestServer()
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
    const { room, a, b, c } = await createPlayingRoom3(baseUrl)
    const send = (token: string, payload: object) => fetch(`${baseUrl}/api/mp/rooms/${room.id}/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player-Token': token },
      body: JSON.stringify(payload),
    })
    const record = store.players.get(a.id)!
    const state = record.gameState as MpGameState
    state.player.stats.funds = record.privateState.stats.funds = 200
    if (action === 'outside') state.player.status = record.status = 'released'
    if (action === 'dilemma') {
      for (const other of [b, c]) assert.equal((await send(other.playerToken, { choiceId: 'SILENT' })).status, 200)
    }
    const payload = action === 'dilemma' ? { choiceId: 'SNITCH' }
      : { action: action === 'transfer' ? 'GIFT_FUNDS' : 'SEND_CARE_PACK', targetPlayerId: b.id }
    const before = structuredClone(store.players)
    const write = store.writeStory.bind(store)
    store.writeStory = async () => { throw new Error('Database transaction aborted') }
    assert.equal((await send(a.playerToken, payload)).status, 500)
    assert.deepEqual(store.players, before)
    store.writeStory = write
    assert.equal((await send(a.playerToken, payload)).status, 200)
    const after = structuredClone(store.players)
    assert.notDeepEqual(after, before)
    assert.equal((await send(a.playerToken, payload)).status, 409)
    assert.deepEqual(store.players, after)
  })
}

test('Month 0 Interrogation Dilemma: 3 Prisoner Dilemma branches, validation (400/409), and strict DTO privacy', async t => {
  // Branch 1: 1 SNITCH (Alice) + 2 SILENT (Bob, Charlie) + DTO privacy before & after resolve
  const s1 = await startStoryTestServer()
  t.after(() => new Promise<void>(r => s1.server.close(() => r())))
  {
    const { room, a, b, c } = await createPlayingRoom3(s1.baseUrl)
    const origSentence = room.sentenceTotal
    const origFunds = room.initialStats.funds

    // Invalid choiceId -> 400
    const badChoice = await fetch(`${s1.baseUrl}/api/mp/rooms/${room.id}/dilemma`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
      body: JSON.stringify({ choiceId: 'INVALID_OPTION' }),
    })
    assert.equal(badChoice.status, 400)

    const emptyChoice = await fetch(`${s1.baseUrl}/api/mp/rooms/${room.id}/dilemma`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
      body: JSON.stringify({ choiceId: '   ' }),
    })
    assert.equal(emptyChoice.status, 400)

    // Alice chooses SNITCH
    const aPick = await fetch(`${s1.baseUrl}/api/mp/rooms/${room.id}/dilemma`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
      body: JSON.stringify({ choiceId: 'SNITCH' }),
    })
    assert.equal(aPick.status, 200)
    const aPickJson = (await aPick.json()) as { data: { resolved: boolean; choiceId: string } }
    assert.equal(aPickJson.data.resolved, false)
    assert.equal(aPickJson.data.choiceId, 'SNITCH')

    // Duplicate submission by Alice -> 409
    const dup = await fetch(`${s1.baseUrl}/api/mp/rooms/${room.id}/dilemma`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
      body: JSON.stringify({ choiceId: 'SILENT' }),
    })
    assert.equal(dup.status, 409)

    // BEFORE resolve: Bob polls GET /api/mp/rooms/:id -> must NOT leak Alice's SNITCH choice or isSnitch
    const pollBeforeRes = await fetch(`${s1.baseUrl}/api/mp/rooms/${room.id}`, {
      headers: { 'X-Player-Token': b.playerToken },
    })
    assert.equal(pollBeforeRes.status, 200)
    const pollBeforeText = await pollBeforeRes.text()
    assert.equal(pollBeforeText.includes('dilemmaChoice'), false)
    assert.equal(pollBeforeText.includes('"choiceId":"SNITCH"'), false)
    assert.equal(pollBeforeText.includes('"myChoice":"SNITCH"'), false)
    const pollBefore = JSON.parse(pollBeforeText) as {
      data: {
        players: Array<Record<string, unknown>>
        storyState: { activeDilemma: { id: string; readyCount: number; totalCount: number; waitingNames: string[]; myChoice: string | null } | null }
      }
    }
    assert.equal(pollBefore.data.storyState.activeDilemma?.id, 'DILEMMA_INTERROGATION_00')
    assert.equal(pollBefore.data.storyState.activeDilemma?.readyCount, 1)
    assert.equal(pollBefore.data.storyState.activeDilemma?.totalCount, 3)
    assert.deepEqual(pollBefore.data.storyState.activeDilemma?.waitingNames, ['Bob', 'Charlie'])
    assert.equal(pollBefore.data.storyState.activeDilemma?.myChoice, null)
    for (const pub of pollBefore.data.players) {
      assert.deepEqual(Object.keys(pub).sort(), PUBLIC_PLAYER_KEYS)
      assert.equal('isSnitch' in pub, false)
    }

    // Bob and Charlie choose SILENT -> resolves on Charlie's submit
    const bPick = await fetch(`${s1.baseUrl}/api/mp/rooms/${room.id}/dilemma`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': b.playerToken },
      body: JSON.stringify({ choiceId: 'SILENT' }),
    })
    assert.equal(((await bPick.json()) as { data: { resolved: boolean } }).data.resolved, false)

    const cPick = await fetch(`${s1.baseUrl}/api/mp/rooms/${room.id}/dilemma`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': c.playerToken },
      body: JSON.stringify({ choiceId: 'SILENT' }),
    })
    const cPickJson = (await cPick.json()) as { data: { resolved: boolean; roomAlert?: string } }
    assert.equal(cPickJson.data.resolved, true)
    assert.match(cPickJson.data.roomAlert ?? '', /Có 1 kẻ trong phòng/)

    // AFTER resolve: Bob polls GET /api/mp/rooms/:id -> Alice's identity as snitch & funds must NOT leak
    const pollAfterRes = await fetch(`${s1.baseUrl}/api/mp/rooms/${room.id}`, {
      headers: { 'X-Player-Token': b.playerToken },
    })
    const pollAfterText = await pollAfterRes.text()
    assert.equal(pollAfterText.includes('Mật ước đẫm máu (Bí mật)'), false)
    assert.equal(pollAfterText.includes('"isSnitch":true'), false)
    assert.equal(pollAfterText.includes('BETRAYER'), false)
    assert.equal(pollAfterText.includes(String(origFunds + 120)), false)

    const pollAfter = JSON.parse(pollAfterText) as {
      data: {
        players: Array<Record<string, unknown>>
        myPrivate: { isSnitch: boolean; sentenceRemaining: number; stats: { funds: number } }
        storyState: { interrogationResolved: boolean; activeDilemma: unknown }
      }
    }
    assert.equal(pollAfter.data.storyState.interrogationResolved, true)
    assert.equal(pollAfter.data.storyState.activeDilemma, null)
    assert.equal(pollAfter.data.myPrivate.isSnitch, false)
    assert.ok(pollAfter.data.myPrivate.sentenceRemaining > origSentence)
    for (const pub of pollAfter.data.players) {
      assert.deepEqual(Object.keys(pub).sort(), PUBLIC_PLAYER_KEYS)
    }

    // Alice got 20% cut + 120 funds + isSnitch = true
    const alicePoll = (await (
      await fetch(`${s1.baseUrl}/api/mp/rooms/${room.id}`, { headers: { 'X-Player-Token': a.playerToken } })
    ).json()) as { data: { myPrivate: { isSnitch: boolean; sentenceRemaining: number; stats: { funds: number }; consequenceTags: string[] } } }
    assert.equal(alicePoll.data.myPrivate.isSnitch, true)
    assert.equal(alicePoll.data.myPrivate.stats.funds, origFunds + 120)
    assert.ok(alicePoll.data.myPrivate.sentenceRemaining < origSentence)
    assert.ok(alicePoll.data.myPrivate.consequenceTags.includes('BETRAYER'))
  }

  // Branch 2: All SILENT
  const s2 = await startStoryTestServer()
  t.after(() => new Promise<void>(r => s2.server.close(() => r())))
  {
    const { room, a, b, c } = await createPlayingRoom3(s2.baseUrl)
    for (const member of [a, b, c]) {
      await fetch(`${s2.baseUrl}/api/mp/rooms/${room.id}/dilemma`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': member.playerToken },
        body: JSON.stringify({ choiceId: 'SILENT' }),
      })
    }
    const aliceRec = s2.store.players.get(a.id)!
    assert.equal(aliceRec.privateState.isSnitch, false)
    assert.equal(aliceRec.privateState.stats.respect, room.initialStats.respect + 8)
    assert.equal(aliceRec.privateState.stats.sanity, room.initialStats.sanity + 6)
    assert.equal((aliceRec.gameState as MpGameState).player.sentenceTotal, room.sentenceTotal)
  }

  // Branch 3: All SNITCH -> deal voided, all +10% sentence + isSnitch + BETRAYER
  const s3 = await startStoryTestServer()
  t.after(() => new Promise<void>(r => s3.server.close(() => r())))
  {
    const { room, a, b, c } = await createPlayingRoom3(s3.baseUrl)
    for (const member of [a, b, c]) {
      await fetch(`${s3.baseUrl}/api/mp/rooms/${room.id}/dilemma`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': member.playerToken },
        body: JSON.stringify({ choiceId: 'SNITCH' }),
      })
    }
    const expectedExtra = Math.max(4, Math.round(room.sentenceTotal * 0.1))
    for (const member of [a, b, c]) {
      const rec = s3.store.players.get(member.id)!
      const gs = rec.gameState as MpGameState
      assert.equal(rec.privateState.isSnitch, true)
      assert.ok(rec.privateState.consequenceTags.includes('BETRAYER'))
      assert.equal(gs.player.sentenceTotal, room.sentenceTotal + expectedExtra)
      assert.equal(rec.privateState.stats.funds, room.initialStats.funds) // No +120 reward
    }
  }
})

test('Shared 4-month dilemmas (month 4 & 16): selectActiveMpDilemma, SHAKEDOWN, BLOOD_DEBT, ESCAPE_PACT, and voteKick auto-resolve', async t => {
  // 1. selectActiveMpDilemma gating by month
  assert.equal(selectActiveMpDilemma('SEED-1', 0, false)?.id, 'DILEMMA_INTERROGATION_00')
  assert.equal(selectActiveMpDilemma('SEED-1', 0, true), null)
  assert.equal(selectActiveMpDilemma('SEED-1', 3, true), null)

  for (let i = 0; i < 40; i++) {
    const d4 = selectActiveMpDilemma(`SEED-${i}`, 4, true)
    assert.ok(d4 && ['DILEMMA_SHAKEDOWN', 'DILEMMA_BLOOD_DEBT', 'DILEMMA_RIOT_CELL'].includes(d4.id))
  }
  const seenM16 = new Set<string>()
  for (let i = 0; i < 50; i++) {
    const d16 = selectActiveMpDilemma(`SEED-${i}`, 16, true)
    if (d16) seenM16.add(d16.id)
  }
  assert.ok(seenM16.has('DILEMMA_ESCAPE_PACT'), 'DILEMMA_ESCAPE_PACT must appear in month >= 16 pool')

  // 2. resolveSharedMpDilemma scenarios
  const mkState = (id: string, name: string): MpGameState =>
    buildInitialMpGameState({
      roomSeed: 'DILEMMA-ROOM',
      playerId: id,
      displayName: name,
      countryId: 'US',
      crimeId: 'FRAUD',
      sentenceTotal: 80,
      initialStats: { health: 80, sanity: 70, rehab: 50, respect: 30, funds: 200 },
      familySupport: 1,
      gangTier: 1,
      isWrongful: false,
    })

  // SHAKEDOWN: TAKE_FALL vs KEEP_MOUTH_SHUT
  const shakeTake = resolveSharedMpDilemma('DILEMMA_SHAKEDOWN', 4, [
    { state: mkState('p1', 'A'), choiceId: 'TAKE_FALL' },
    { state: mkState('p2', 'B'), choiceId: 'KEEP_MOUTH_SHUT' },
    { state: mkState('p3', 'C'), choiceId: 'KEEP_MOUTH_SHUT' },
  ])
  assert.equal(shakeTake.states.get('p1')!.player.flags.strikes, 2)
  assert.equal(shakeTake.states.get('p1')!.player.flags.solitaryMonths, 2)
  assert.equal(shakeTake.states.get('p1')!.player.stats.respect, 52)
  assert.equal(shakeTake.states.get('p2')!.player.flags.strikes, 0)

  // BLOOD_DEBT: 1 FIGHT_BACK vs 2 FREE_RIDE -> insufficient pool & solo fighter -24 health
  const bloodFail = resolveSharedMpDilemma('DILEMMA_BLOOD_DEBT', 8, [
    { state: mkState('p1', 'A'), choiceId: 'FIGHT_BACK' },
    { state: mkState('p2', 'B'), choiceId: 'FREE_RIDE' },
    { state: mkState('p3', 'C'), choiceId: 'FREE_RIDE' },
  ])
  assert.equal(bloodFail.states.get('p1')!.player.stats.health, 56) // 80 - 24
  assert.equal(bloodFail.states.get('p2')!.player.stats.health, 65) // 80 - 15

  // ESCAPE_PACT: RAT_OUT_ESCAPE catches JOIN_BREAKOUT runners
  const escapeRat = resolveSharedMpDilemma('DILEMMA_ESCAPE_PACT', 16, [
    { state: mkState('p1', 'A'), choiceId: 'JOIN_BREAKOUT' },
    { state: mkState('p2', 'B'), choiceId: 'JOIN_BREAKOUT' },
    { state: mkState('p3', 'C'), choiceId: 'RAT_OUT_ESCAPE' },
  ])
  const rat = escapeRat.states.get('p3')!
  const runner = escapeRat.states.get('p1')!
  assert.equal(rat.player.flags.isSnitch, true)
  assert.ok(rat.player.consequenceTags.includes('BETRAYER'))
  assert.equal(rat.player.stats.funds, 380) // 200 + 180
  assert.ok(rat.player.sentenceRemaining < 80) // 35% cut
  assert.equal(runner.player.stats.health, 45) // 80 - 35
  assert.equal(runner.player.sentenceTotal, 98) // 80 + 18
  assert.equal(runner.player.flags.strikes, 2)
  assert.equal(runner.player.flags.solitaryMonths, 4) // 2 from addMpStrike(2) + 2 explicit

  // 3. voteKick auto-resolves pending dilemma when only kicked player's vote was missing
  const { server, baseUrl, store } = await startStoryTestServer()
  t.after(() => new Promise<void>(r => server.close(() => r())))
  const { room, a, b, c } = await createPlayingRoom3(baseUrl)

  // Move room to month = 4 with interrogation resolved
  store.rooms.get(room.id)!.currentMonth = 4
  for (const member of [a, b, c]) {
    const rec = store.players.get(member.id)!
    rec.currentMonth = 4
    const gs = rec.gameState as MpGameState
    gs.currentMonth = 4
    gs.interrogationResolved = true
  }
  const expectedDilemma = selectActiveMpDilemma(room.seed, 4, true)!
  const opt0 = expectedDilemma.options[0]!.id

  // A and B submit dilemma choice; C stalls
  const aSub = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/dilemma`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
    body: JSON.stringify({ choiceId: opt0 }),
  })
  assert.equal(((await aSub.json()) as { data: { resolved: boolean } }).data.resolved, false)

  const bSub = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/dilemma`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': b.playerToken },
    body: JSON.stringify({ choiceId: opt0 }),
  })
  assert.equal(((await bSub.json()) as { data: { resolved: boolean } }).data.resolved, false)

  // A and B vote-kick C -> vote passes -> pending dilemma for month 4 auto-resolves!
  await fetch(`${baseUrl}/api/mp/rooms/${room.id}/votekick`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
    body: JSON.stringify({ targetPlayerId: c.id }),
  })
  const kick2 = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/votekick`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': b.playerToken },
    body: JSON.stringify({ targetPlayerId: c.id }),
  })
  const kick2Json = (await kick2.json()) as { data: { passed: boolean } }
  assert.equal(kick2Json.data.passed, true)

  const stateA = store.players.get(a.id)!.gameState as MpGameState
  const stateB = store.players.get(b.id)!.gameState as MpGameState
  assert.equal(stateA.dilemmaMonthResolved, 4)
  assert.equal(stateB.dilemmaMonthResolved, 4)
  assert.equal(stateA.dilemmaChoice, null)
})

test('resolveMpPlayerMonth triggers 12-month sentence review when eligible and respects guard conditions', () => {
  const mkReviewState = (seedSuffix: string): MpGameState => {
    const st = buildInitialMpGameState({
      roomSeed: `REVIEW-${seedSuffix}`,
      playerId: 'p1',
      displayName: 'Reviewer',
      countryId: 'VN',
      crimeId: 'FRAUD',
      sentenceTotal: 60,
      initialStats: { health: 85, sanity: 80, rehab: 95, respect: 50, funds: 200 },
      familySupport: 2,
      gangTier: 0,
      isWrongful: false,
    })
    st.currentMonth = 11
    st.player.served = 11
    st.player.sentenceRemaining = 49
    return st
  }

  // Try deterministic seeds until we verify an actual reduction at month 12 (served = 12, ratio = 12/60 = 0.2 >= 0.2)
  let reducedState: MpGameState | null = null
  for (let i = 0; i < 30; i++) {
    const candidate = resolveMpPlayerMonth(mkReviewState(String(i)), 'HARD_LABOR', {
      monthlyDecay: { health: -1, sanity: -1 },
      sentenceReviewMod: 1.5,
      minSentenceRatioForReview: 0.2,
    })
    if ((candidate.player.totalReductionsCount ?? 0) === 1) {
      reducedState = candidate
      break
    }
  }
  assert.ok(reducedState, 'Should grant periodic 12-month sentence reduction when rehab is high')
  assert.ok((reducedState.player.reducedMonths ?? 0) > 0)
  assert.ok(reducedState.player.sentenceRemaining < 48)
  assert.ok(reducedState.eventLog.some(entry => entry.title === 'Xét giảm án định kỳ'))

  // Guard 1: ratio below minSentenceRatioForReview -> no review triggered
  const tooEarly = resolveMpPlayerMonth(mkReviewState('0'), 'HARD_LABOR', {
    monthlyDecay: { health: -1, sanity: -1 },
    sentenceReviewMod: 1.5,
    minSentenceRatioForReview: 0.5, // 12/60 = 0.2 < 0.5
  })
  assert.equal(tooEarly.player.totalReductionsCount ?? 0, 0)
  assert.equal(tooEarly.player.sentenceRemaining, 48)

  // Guard 2: totalReductionsCount already 2 -> skipped
  const capped = mkReviewState('0')
  capped.player.totalReductionsCount = 2
  const afterCapped = resolveMpPlayerMonth(capped, 'HARD_LABOR', {
    monthlyDecay: { health: -1, sanity: -1 },
    sentenceReviewMod: 1.5,
    minSentenceRatioForReview: 0.2,
  })
  assert.equal(afterCapped.player.sentenceRemaining, 48)
})

test('Inmate transfer (POST /api/mp/rooms/:id/transfer): GIFT_FUNDS, SMUGGLE_MEDS, EXTORT_CELLMATE & guards', async t => {
  const { server, baseUrl, store } = await startStoryTestServer()
  t.after(() => new Promise<void>(r => server.close(() => r())))
  const { room, a, b, c } = await createPlayingRoom3(baseUrl)

  const setFundsRespect = (pid: string, funds: number, respect: number, health = 60) => {
    const rec = store.players.get(pid)!
    rec.respect = respect
    rec.privateState.stats.funds = funds
    rec.privateState.stats.respect = respect
    rec.privateState.stats.health = health
    const gs = rec.gameState as MpGameState
    gs.player.stats.funds = funds
    gs.player.stats.respect = respect
    gs.player.stats.health = health
  }

  // Insufficient funds for GIFT_FUNDS (< 40) -> 409
  setFundsRespect(a.id, 39, 30)
  const poorGift = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
    body: JSON.stringify({ targetPlayerId: b.id, action: 'GIFT_FUNDS' }),
  })
  assert.equal(poorGift.status, 409)

  // Self-transfer -> 400
  setFundsRespect(a.id, 100, 30)
  const selfXfer = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
    body: JSON.stringify({ targetPlayerId: a.id, action: 'GIFT_FUNDS' }),
  })
  assert.equal(selfXfer.status, 400)

  // Happy GIFT_FUNDS
  setFundsRespect(b.id, 50, 20)
  const okGift = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
    body: JSON.stringify({ targetPlayerId: b.id, action: 'GIFT_FUNDS' }),
  })
  assert.equal(okGift.status, 200)
  assert.equal(store.players.get(a.id)!.privateState.stats.funds, 60) // 100 - 40
  assert.equal(store.players.get(b.id)!.privateState.stats.funds, 85) // 50 + 35

  // Second transfer in same month by A -> 409
  const secondXfer = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
    body: JSON.stringify({ targetPlayerId: c.id, action: 'GIFT_FUNDS' }),
  })
  assert.equal(secondXfer.status, 409)

  // B performs SMUGGLE_MEDS to C (needs >= 45)
  setFundsRespect(b.id, 44, 20)
  const poorMeds = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': b.playerToken },
    body: JSON.stringify({ targetPlayerId: c.id, action: 'SMUGGLE_MEDS' }),
  })
  assert.equal(poorMeds.status, 409)

  setFundsRespect(b.id, 60, 20)
  setFundsRespect(c.id, 50, 20, 50)
  const okMeds = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': b.playerToken },
    body: JSON.stringify({ targetPlayerId: c.id, action: 'SMUGGLE_MEDS' }),
  })
  assert.equal(okMeds.status, 200)
  assert.equal(store.players.get(b.id)!.privateState.stats.funds, 15)
  assert.equal(store.players.get(c.id)!.privateState.stats.health, 62)

  // C attempts EXTORT_CELLMATE on B: boundary respect +9 -> 409, exact respect +10 -> 200
  setFundsRespect(b.id, 100, 30)
  setFundsRespect(c.id, 50, 39) // only +9
  const weakExtort = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': c.playerToken },
    body: JSON.stringify({ targetPlayerId: b.id, action: 'EXTORT_CELLMATE' }),
  })
  assert.equal(weakExtort.status, 409)

  setFundsRespect(c.id, 50, 40) // exact +10
  const okExtort = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': c.playerToken },
    body: JSON.stringify({ targetPlayerId: b.id, action: 'EXTORT_CELLMATE' }),
  })
  assert.equal(okExtort.status, 200)
  assert.equal(store.players.get(c.id)!.privateState.stats.funds, 80)
  assert.equal(store.players.get(b.id)!.privateState.stats.funds, 70)
})

test('Outside connections (POST /api/mp/rooms/:id/outside): SEND_CARE_PACK, SMUGGLE_CONTRABAND, RAID_STASH & guards', async t => {
  // rngVal = 0.25 (< 0.7 -> SMUGGLE_CONTRABAND succeeds)
  const s = await startStoryTestServer(0.25)
  t.after(() => new Promise<void>(r => s.server.close(() => r())))
  const { room, a, b, c } = await createPlayingRoom3(s.baseUrl)

  // While A is still in_prison -> 409
  const inmateBlocked = await fetch(`${s.baseUrl}/api/mp/rooms/${room.id}/outside`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
    body: JSON.stringify({ action: 'RAID_STASH' }),
  })
  assert.equal(inmateBlocked.status, 409)

  // Release A while B & C remain in_prison
  const recA = s.store.players.get(a.id)!
  recA.status = 'released'
  ;(recA.gameState as MpGameState).player.status = 'released'

  // Check storyState flags: A has canActOutsideThisMonth = true, canTransferThisMonth = false
  const pollA = (await (
    await fetch(`${s.baseUrl}/api/mp/rooms/${room.id}`, { headers: { 'X-Player-Token': a.playerToken } })
  ).json()) as { data: { storyState: { canActOutsideThisMonth: boolean; canTransferThisMonth: boolean } } }
  assert.equal(pollA.data.storyState.canActOutsideThisMonth, true)
  assert.equal(pollA.data.storyState.canTransferThisMonth, false)

  // SEND_CARE_PACK to B
  const bFunds0 = s.store.players.get(b.id)!.privateState.stats.funds
  const aFunds0 = s.store.players.get(a.id)!.privateState.stats.funds
  const careRes = await fetch(`${s.baseUrl}/api/mp/rooms/${room.id}/outside`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
    body: JSON.stringify({ action: 'SEND_CARE_PACK', targetPlayerId: b.id }),
  })
  assert.equal(careRes.status, 200)
  assert.equal(s.store.players.get(a.id)!.privateState.stats.funds, aFunds0 - 30)
  assert.equal(s.store.players.get(b.id)!.privateState.stats.funds, bFunds0 + 45)

  // Second outside action in same month -> 409
  const dupOut = await fetch(`${s.baseUrl}/api/mp/rooms/${room.id}/outside`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
    body: JSON.stringify({ action: 'RAID_STASH' }),
  })
  assert.equal(dupOut.status, 409)

  // Advance room month to 1 -> test SMUGGLE_CONTRABAND as escaped player & month 2 -> RAID_STASH
  s.store.rooms.get(room.id)!.currentMonth = 1
  recA.status = 'escaped'
  ;(recA.gameState as MpGameState).player.status = 'escaped'
  const smuggleRes = await fetch(`${s.baseUrl}/api/mp/rooms/${room.id}/outside`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
    body: JSON.stringify({ action: 'SMUGGLE_CONTRABAND', targetPlayerId: c.id }),
  })
  assert.equal(smuggleRes.status, 200)

  s.store.rooms.get(room.id)!.currentMonth = 2
  const bBeforeRaid = s.store.players.get(b.id)!.privateState.stats.funds
  const cBeforeRaid = s.store.players.get(c.id)!.privateState.stats.funds
  const aBeforeRaid = s.store.players.get(a.id)!.privateState.stats.funds
  const raidRes = await fetch(`${s.baseUrl}/api/mp/rooms/${room.id}/outside`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
    body: JSON.stringify({ action: 'RAID_STASH' }),
  })
  assert.equal(raidRes.status, 200)
  assert.equal(s.store.players.get(a.id)!.privateState.stats.funds, aBeforeRaid + 150)
  assert.equal(s.store.players.get(b.id)!.privateState.stats.funds, bBeforeRaid - 25)
  assert.equal(s.store.players.get(c.id)!.privateState.stats.funds, cBeforeRaid - 25)

  // Also test SMUGGLE_CONTRABAND bust branch deterministically via direct RNG check
  const { applyMpOutsideAction } = await import('../src/domain/mpTurnEngine.js')
  const outsideActor = structuredClone(s.store.players.get(a.id)!.gameState as MpGameState)
  // Find a seed whose first nextMpRng value is >= 0.7 (bust)
  let bustSeed = 0
  for (let i = 1; i <= 50; i++) {
    const candidate = (i * 100_000_000) >>> 0
    const next = (Math.imul(candidate, 1664525) + 1013904223) >>> 0
    if (next / 4294967296 >= 0.7) {
      bustSeed = candidate
      break
    }
  }
  assert.ok(bustSeed > 0)
  outsideActor.rngState = { seed: bustSeed, counter: 0 }
  const targetInmate = structuredClone(s.store.players.get(b.id)!.gameState as MpGameState)
  const bustOut = applyMpOutsideAction(outsideActor, [targetInmate], targetInmate.player.id, 'SMUGGLE_CONTRABAND', 3)
  assert.equal(bustOut.updatedActives.get(b.id)!.player.flags.strikes, targetInmate.player.flags.strikes + 1)
  assert.match(bustOut.roomAlert, /Bể mánh tuồn hàng/)
  assert.ok(hashSeedToUint32('check') >= 0)
})

test('QuickChat 18+ presets work end-to-end and SupabaseMultiplayerStore maps constraint error to 409 CONFLICT', async t => {
  const { server, baseUrl } = await startStoryTestServer()
  t.after(() => new Promise<void>(r => server.close(() => r())))
  const { room, a } = await createPlayingRoom3(baseUrl)

  const newCodes: QuickChatCode[] = [
    'KEEP_SILENT',
    'WATCH_SNITCH',
    'NEED_FUNDS_HELP',
    'COVER_SHAKEDOWN',
    'PLAN_BREAKOUT',
    'PAY_DEBT_NOW',
  ]
  for (const presetCode of newCodes) {
    const res = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/quickchat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
      body: JSON.stringify({ presetCode }),
    })
    assert.equal(res.status, 201)
    const json = (await res.json()) as { data: { presetCode: string } }
    assert.equal(json.data.presetCode, presetCode)
  }

  const badCode = await fetch(`${baseUrl}/api/mp/rooms/${room.id}/quickchat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.playerToken },
    body: JSON.stringify({ presetCode: 'NOT_A_PRESET' }),
  })
  assert.equal(badCode.status, 400)

  const stateRes = await fetch(`${baseUrl}/api/mp/rooms/${room.id}`, {
    headers: { 'X-Player-Token': a.playerToken },
  })
  const stateJson = (await stateRes.json()) as { data: { recentChats: MpMessage[] } }
  assert.deepEqual(
    stateJson.data.recentChats.map(m => m.presetCode),
    newCodes,
  )

  // Test SupabaseMultiplayerStore.addMessage converts mp_messages_preset_code_check into 409 MpError (not 500)
  const supaStore = new SupabaseMultiplayerStore({
    url: 'https://demo.supabase.co',
    secretKey: 'sb_secret_test',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          code: '23514',
          message: 'new row for relation "mp_messages" violates check constraint "mp_messages_preset_code_check"',
        }),
        { status: 400 },
      ),
  })
  await assert.rejects(
    () => supaStore.addMessage('room-1', 'player-1', 'KEEP_SILENT'),
    (err: unknown) => err instanceof MpError && err.status === 409 && err.code === 'CONFLICT',
  )
})

test('Warm HTTP latency check for GET /api/catalog, GET /api/mp/rooms/:id, POST /api/mp/rooms/:id/dilemma', async t => {
  const { server, baseUrl } = await startStoryTestServer()
  t.after(() => new Promise<void>(r => server.close(() => r())))

  const { room: warmRoom, a: warmA } = await createPlayingRoom3(baseUrl)
  const { room: benchRoom, a, b, c } = await createPlayingRoom3(baseUrl)

  const measureMs = async (fn: () => Promise<Response>) => {
    const start = performance.now()
    const res = await fn()
    await res.arrayBuffer()
    const elapsed = performance.now() - start
    assert.equal(res.status, 200)
    return Number(elapsed.toFixed(2))
  }

  // Cold-start request #1 (discarded)
  await measureMs(() => fetch(`${baseUrl}/api/catalog`))
  await measureMs(() => fetch(`${baseUrl}/api/mp/rooms/${warmRoom.id}`, { headers: { 'X-Player-Token': warmA.playerToken } }))
  await measureMs(() =>
    fetch(`${baseUrl}/api/mp/rooms/${warmRoom.id}/dilemma`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': warmA.playerToken },
      body: JSON.stringify({ choiceId: 'SILENT' }),
    }),
  )

  // 3 consecutive warm requests per endpoint
  const catalogWarm: number[] = []
  const getRoomWarm: number[] = []
  const dilemmaWarm: number[] = []

  for (let i = 0; i < 3; i++) {
    catalogWarm.push(await measureMs(() => fetch(`${baseUrl}/api/catalog`)))
  }
  for (let i = 0; i < 3; i++) {
    getRoomWarm.push(
      await measureMs(() =>
        fetch(`${baseUrl}/api/mp/rooms/${benchRoom.id}`, { headers: { 'X-Player-Token': a.playerToken } }),
      ),
    )
  }
  for (const member of [a, b, c]) {
    dilemmaWarm.push(
      await measureMs(() =>
        fetch(`${baseUrl}/api/mp/rooms/${benchRoom.id}/dilemma`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Player-Token': member.playerToken },
          body: JSON.stringify({ choiceId: 'SILENT' }),
        }),
      ),
    )
  }

  console.log(
    `[WARM LATENCY ms] GET /api/catalog=${JSON.stringify(catalogWarm)} | GET /api/mp/rooms/:id=${JSON.stringify(getRoomWarm)} | POST /api/mp/rooms/:id/dilemma=${JSON.stringify(dilemmaWarm)}`,
  )

  for (const ms of [...catalogWarm, ...getRoomWarm, ...dilemmaWarm]) {
    assert.ok(ms < 1000, `Expected warm API latency < 1000ms, got ${ms}ms`)
  }
})

test('mandatory choices, private memories and retry after a lost final-commit response', async t => {
  const { baseUrl, server, store } = await startStoryTestServer()
  t.after(() => server.close())
  const { room, a, b, c } = await createPlayingRoom3(baseUrl)
  const post = (route: string, member: typeof a, body: object, signal?: AbortSignal) =>
    fetch(`${baseUrl}/api/mp/rooms/${room.id}/${route}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player-Token': member.playerToken },
      body: JSON.stringify(body), signal,
    })
  const turn = { expectedMonth: 0, stance: 'LAY_LOW' }
  assert.equal((await post('commit', a, { stance: 'LAY_LOW' })).status, 400)
  assert.equal((await post('dilemma', a, { choiceId: 'SILENT' })).status, 200)
  assert.equal((await post('commit', a, turn)).status, 409)
  for (const member of [b, c]) assert.equal((await post('dilemma', member, { choiceId: 'SILENT' })).status, 200)
  const record = store.players.get(a.id)!
  const state = record.gameState as MpGameState
  state.player.stats.funds = record.privateState.stats.funds = 100
  assert.equal((await post('transfer', a, { action: 'SMUGGLE_MEDS', targetPlayerId: b.id })).status, 200)
  const afterTransfer = store.players.get(a.id)!.gameState as MpGameState
  afterTransfer.pendingEventId = 'pending-choice'
  assert.equal((await post('commit', a, turn)).status, 409)
  delete afterTransfer.pendingEventId
  for (const member of [a, a, b]) assert.equal((await post('commit', member, turn)).status, 200)
  const before = structuredClone(store.players)
  const write = store.writeTurn.bind(store)
  store.writeTurn = async () => { throw new Error('database connection lost') }
  assert.equal((await post('commit', c, turn)).status, 500)
  assert.deepEqual(store.players, before)
  assert.equal(store.rooms.get(room.id)!.currentMonth, 0)
  const connection = new AbortController()
  store.writeTurn = async (...args) => {
    await write(...args)
    connection.abort()
  }
  await assert.rejects(post('commit', c, turn, connection.signal), { name: 'AbortError' })
  store.writeTurn = write
  const saved = structuredClone(store.players)
  const response = await post('commit', c, turn)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).data.resolved, true)
  assert.deepEqual(store.players, saved)
  assert.equal(store.rooms.get(room.id)!.currentMonth, 1)
  for (const member of [a, b, c]) {
    const player = store.players.get(member.id)!
    assert.equal(player.currentMonth, 1)
    assert.equal(player.committedStance, null)
    const state = player.gameState as MpGameState
    const memories = state.eventLog.filter(entry => entry.title === 'Chuyện tháng trước')
    assert.equal(memories.length, member === c ? 0 : 1)
    if (member !== c) {
      assert.equal(memories[0]!.month, 1)
      assert.ok(memories[0]!.text.includes(member === a ? b.name : a.name))
    }
    assert.equal(state.transferMemories, undefined)
  }
})
