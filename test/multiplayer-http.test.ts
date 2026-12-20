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
import { GameApiService } from '../src/application/gameApiService.js'
import { MultiplayerService } from '../src/application/multiplayerService.js'
import type {
  AddMpPlayerInput,
  CreateMpRoomInput,
  MultiplayerStore,
  UpdateMpPlayerPatch,
  UpdateMpRoomPatch,
} from '../src/application/ports/multiplayerStore.js'
import type {
  MpMessage,
  MpPlayerRecord,
  MpRoom,
  MpVotekick,
  QuickChatCode,
} from '../src/domain/multiplayer.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const dataDir = join(__dirname, '..', 'data')

class InMemoryMultiplayerStore implements MultiplayerStore {
  async deleteLobbyRoom(roomId: string) {
    this.rooms.delete(roomId)
    for (const player of this.players.values()) if (player.roomId === roomId) this.players.delete(player.id)
  }

  async deleteLobbyPlayer(roomId: string, playerId: string) {
    if (this.players.get(playerId)?.roomId === roomId) this.players.delete(playerId)
  }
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
  failNextCreate = false

  async createRoom(input: CreateMpRoomInput): Promise<MpRoom> {
    if (this.failNextCreate) {
      this.failNextCreate = false
      throw new Error('DB_CONNECTION_ERROR')
    }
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
      text: presetCode,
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
    if (this.votekicks.some(v => v.roomId === roomId && v.targetPlayerId === targetPlayerId && v.voterId === voterId)) return null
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
    const needed = Math.max(1, Math.min(active.length - 1, Math.ceil(active.length * 2 / 3)))
    const ballots = this.votekicks.filter(v => v.targetPlayerId === targetPlayerId && active.some(p => p.id === v.voterId))
    if (ballots.length >= needed) {
      const target = this.players.get(targetPlayerId)!
      target.status = 'deceased'
      target.kickedAt = vk.createdAt
      target.finalStats = { ...target.privateState.stats }
      if (active.length === 2) this.rooms.get(roomId)!.status = 'finished'
    }
    return { votes: ballots.length, needed, passed: ballots.length >= needed }
  }

  async listVotekicks(roomId: string): Promise<MpVotekick[]> {
    return this.votekicks
      .filter(v => v.roomId === roomId)
      .map(v => structuredClone(v))
  }

}

function preparePlayingTurn(store: InMemoryMultiplayerStore, roomId: string) {
  store.rooms.get(roomId)!.status = 'playing'
  for (const member of store.players.values()) {
    if (member.roomId === roomId && member.gameState) Object.assign(member.gameState, { interrogationResolved: true })
  }
}

function prepareNextStanceTurn(store: InMemoryMultiplayerStore, roomId: string) {
  for (const player of store.players.values()) {
    if (player.roomId === roomId && player.gameState) Object.assign(player.gameState, { pendingEventId: null })
  }
}
async function startTestServer(nowFn?: () => Date) {
  const store = new InMemoryMultiplayerStore()
  const catalogStore = new FileCatalogStore(dataDir)
  const tokenHasher = new Sha256TokenHasher()
  const gameService = new GameApiService(catalogStore, new FileSaveStore(join(__dirname, '..', '.tmp-saves')), tokenHasher)
  let seq = 0
  const mpService = new MultiplayerService(store, catalogStore, tokenHasher, {
    rng: () => 0.25,
    now: nowFn ?? (() => new Date('2026-12-17T08:00:00.000Z')),
    randomUuid: () => `test-uuid-${++seq}-${randomUUID()}`,
  })
  const server = createApi(gameService, { multiplayerService: mpService })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { server, baseUrl: `http://127.0.0.1:${port}`, store }
}

async function createRoom(baseUrl: string, hostName = 'Player A') {
  const res = await fetch(`${baseUrl}/api/mp/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hostName }),
  })
  const body = (await res.json()) as {
    ok: true
    data: { room: { id: string; status: string }; me: { id: string; name: string; playerToken: string } }
  }
  return { res, body }
}

async function joinRoom(baseUrl: string, roomId: string, playerName: string) {
  const res = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ playerName }),
  })
  const body = (await res.json()) as {
    ok: boolean
    data?: { room: { id: string; status: string }; me: { id: string; name: string; playerToken: string } }
  }
  return { res, body }
}

test('MP-2 #1 POST /api/mp/rooms creates room, handles invalid hostName (400) and DB failure (500)', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    const bad = await fetch(`${baseUrl}/api/mp/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostName: '   ' }),
    })
    assert.equal(bad.status, 400)

    store.failNextCreate = true
    const dbErr = await fetch(`${baseUrl}/api/mp/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostName: 'Player A' }),
    })
    assert.equal(dbErr.status, 500)

    const { res, body } = await createRoom(baseUrl, 'Player A')
    assert.equal(res.status, 201)
    assert.equal(body.ok, true)
    assert.equal(body.data.room.status, 'lobby')
    assert.ok(body.data.me.playerToken.length > 10)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-2 #2 POST /api/mp/rooms/:id/join handles happy path, 404, room full (409), and already playing (409)', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    const notFound = await joinRoom(baseUrl, 'missing-room', 'Player B')
    assert.equal(notFound.res.status, 404)

    const { body: created } = await createRoom(baseUrl, 'Player A')
    const roomId = created.data.room.id

    const b = await joinRoom(baseUrl, roomId, 'Player B')
    assert.equal(b.res.status, 201)
    assert.equal(b.body.data?.room.status, 'lobby')

    const c = await joinRoom(baseUrl, roomId, 'Player C')
    assert.equal(c.res.status, 201)
    assert.equal(c.body.data?.room.status, 'playing')

    const d = await joinRoom(baseUrl, roomId, 'Player D')
    assert.equal(d.res.status, 409)

    // Room with status='playing' manually (even with <3 players) -> 409
    const { body: created2 } = await createRoom(baseUrl, 'Host 2')
    store.rooms.get(created2.data.room.id)!.status = 'playing'
    const lateJoin = await joinRoom(baseUrl, created2.data.room.id, 'Late')
    assert.equal(lateJoin.res.status, 409)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-2 #3 GET /api/mp/rooms/:id enforces auth (401/404), wrong room rejection, and DTO privacy', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    const { body: r1 } = await createRoom(baseUrl, 'Player A')
    const { body: bJoin } = await joinRoom(baseUrl, r1.data.room.id, 'Player B')
    await joinRoom(baseUrl, r1.data.room.id, 'Player C')
    const { body: r2 } = await createRoom(baseUrl, 'Other Host')

    store.players.get(r1.data.me.id)!.privateState.isSnitch = true
    store.players.get(r1.data.me.id)!.privateState.stats.funds = 9999

    assert.equal((await fetch(`${baseUrl}/api/mp/rooms/${r1.data.room.id}`)).status, 401)
    assert.equal(
      (await fetch(`${baseUrl}/api/mp/rooms/${r1.data.room.id}`, { headers: { 'X-Player-Token': 'bad' } })).status,
      401,
    )
    // Wrong room token -> 401
    assert.equal(
      (
        await fetch(`${baseUrl}/api/mp/rooms/${r1.data.room.id}`, {
          headers: { 'X-Player-Token': r2.data.me.playerToken },
        })
      ).status,
      401,
    )
    assert.equal(
      (
        await fetch(`${baseUrl}/api/mp/rooms/missing-id`, {
          headers: { 'X-Player-Token': r1.data.me.playerToken },
        })
      ).status,
      404,
    )

    const okRes = await fetch(`${baseUrl}/api/mp/rooms/${r1.data.room.id}`, {
      headers: { 'X-Player-Token': bJoin.data!.me.playerToken },
    })
    assert.equal(okRes.status, 200)
    const text = await okRes.text()
    assert.equal(text.includes('9999'), false)
    assert.equal(text.includes(r1.data.me.playerToken), false)
    assert.equal(text.includes(bJoin.data!.me.playerToken), false)

    const parsed = JSON.parse(text) as {
      ok: true
      data: {
        players: Array<Record<string, unknown>>
        myPrivate: {
          id: string
          stats: { health: number; sanity: number; rehab: number; respect: number; funds: number }
          isSnitch: boolean
        }
      }
    }
    assert.equal(parsed.data.players.length, 3)
    const allowedHealthBands = new Set(['khỏe', 'mệt', 'yếu', 'nguy kịch'])
    for (const pub of parsed.data.players) {
      assert.equal(typeof pub.health, 'string')
      assert.equal(allowedHealthBands.has(pub.health as string), true)
      for (const secretKey of ['stats', 'funds', 'sanity', 'rehab', 'isSnitch', 'isWrongful', 'consequenceTags', 'pendingEffects', 'playerTokenHash']) {
        assert.equal(secretKey in pub, false)
      }
    }
    assert.equal(parsed.data.myPrivate.id, bJoin.data!.me.id)
    assert.equal(typeof parsed.data.myPrivate.stats.funds, 'number')
    assert.equal(typeof parsed.data.myPrivate.stats.sanity, 'number')
    assert.equal(typeof parsed.data.myPrivate.stats.rehab, 'number')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-11 room, resolving commit and solo handoff isolate all three private profiles', async t => {
  const { server, baseUrl, store } = await startTestServer()
  t.after(() => { server.close() })
  const { body: host } = await createRoom(baseUrl)
  const roomId = host.data.room.id
  const b = await joinRoom(baseUrl, roomId, 'B')
  const c = await joinRoom(baseUrl, roomId, 'C')
    preparePlayingTurn(store, roomId)
  const members = [host.data.me, b.body.data!.me, c.body.data!.me]
  const url = `${baseUrl}/api/mp/rooms/${roomId}`
  const publicKeys = ['id','name','currentMonth','status','health','respect','gangTier','solitaryMonths',
    'intendedStance','committedStance','lastSeenAt','presenceStatus'].sort()
  for (const member of members) {
    const record = store.players.get(member.id)!
    const state = record.gameState as import('../src/domain/mpTurnEngine.js').MpGameState
    state.eventLog.push({ month: 0, title: 'private', text: 'journal-' + member.id })
    Object.assign(state, { internal: 'storage-only' })
    Object.assign(state.player.stats, { internal: 'storage-only' })
    record.privateState.consequenceTags = ['tag-' + member.id]
  }
  async function read(member: typeof members[number], commit = false) {
    const response = await fetch(url + (commit ? '/commit' : ''), {
      headers: { 'X-Player-Token': member.playerToken, 'Content-Type': 'application/json' },
      ...(commit && { method: 'POST', body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'LAY_LOW' }) }),
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    const raw = await response.text()
    for (const other of members) {
      assert.ok(!raw.includes(other.playerToken))
      assert.ok(!raw.includes(store.players.get(other.id)!.playerTokenHash))
      if (other.id !== member.id) {
        assert.ok(!raw.includes('journal-' + other.id))
        assert.ok(!raw.includes('tag-' + other.id))
      }
    }
    assert.ok(!raw.includes('storage-only'))
    return JSON.parse(raw).data
  }
  for (const member of members) {
    const data = await read(member)
    assert.equal(data.myPrivate.id, member.id)
    assert.deepEqual(data.myPrivate.consequenceTags, ['tag-' + member.id])
    assert.equal(data.myPrivate.recentLogs[0].text, 'journal-' + member.id)
    for (const publicPlayer of data.players) assert.deepEqual(Object.keys(publicPlayer).sort(), publicKeys)
    assert.equal(data.soloState, undefined)
  }
  for (const [i, member] of members.entries()) {
    const data = await read(member, true)
    assert.equal(data.myPrivate?.id, i === 2 ? member.id : undefined)
  }
  store.rooms.get(roomId)!.status = 'finished'
  for (const member of members.slice(1)) store.players.get(member.id)!.status = 'deceased'
  for (const member of members) {
    const data = await read(member)
    assert.equal(data.soloState?.player.id, member.id === host.data.me.id ? member.id : undefined)
  }
  store.players.get(host.data.me.id)!.gameState = store.players.get(members[1].id)!.gameState
  const invalid = await fetch(url, { headers: { 'X-Player-Token': host.data.me.playerToken } })
  assert.equal(invalid.status, 500)
  assert.deepEqual(await invalid.json(), { error: 'INTERNAL_SERVER_ERROR' })
})

test('lobby departure, host removal and two-player start enforce membership', async t => {
  const { server, baseUrl } = await startTestServer()
  t.after(() => { server.close() })
  const { body: host } = await createRoom(baseUrl)
  const id = host.data.room.id
  const url = `${baseUrl}/api/mp/rooms/${id}`
  const token = host.data.me.playerToken
  const post = (action: string, credential: string, targetPlayerId?: string) => fetch(url + '/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player-Token': credential },
    body: JSON.stringify({ targetPlayerId }),
  })
  const roster = async () => (await (await fetch(url, { headers: { 'X-Player-Token': token } })).json()).data.players
  assert.equal((await post('start', token)).status, 409)
  const guest = (await joinRoom(baseUrl, id, 'Duy')).body.data!.me
  assert.equal((await post('start', guest.playerToken)).status, 403)
  assert.equal((await post('kick', guest.playerToken, host.data.me.id)).status, 403)
  assert.equal((await post('leave', guest.playerToken)).status, 200)
  assert.equal((await roster()).length, 1)
  const next = (await joinRoom(baseUrl, id, 'Lan')).body.data!.me
  assert.equal((await post('kick', token, next.id)).status, 200)
  assert.equal((await fetch(url, { headers: { 'X-Player-Token': next.playerToken } })).status, 401)
  assert.equal((await roster()).length, 1)
  await joinRoom(baseUrl, id, 'Minh')
  assert.equal((await post('start', token)).status, 200)
  assert.equal((await joinRoom(baseUrl, id, 'Late')).res.status, 409)
  assert.equal((await post('leave', token)).status, 409)
  assert.equal((await roster()).length, 2)
})

test('MP-2 #4 PATCH /api/mp/rooms/:id/stance updates intendedStance and validates enum/commit conflict', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    const { body: r1 } = await createRoom(baseUrl, 'Player A')
    const tokenA = r1.data.me.playerToken
    const roomId = r1.data.room.id
    await joinRoom(baseUrl, roomId, 'Player B')
    preparePlayingTurn(store, roomId)

    const bad = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/stance`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': tokenA },
      body: JSON.stringify({ intendedStance: 'INVALID' }),
    })
    assert.equal(bad.status, 400)

    const ok = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/stance`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': tokenA },
      body: JSON.stringify({ intendedStance: 'TRAIN_STUDY' }),
    })
    assert.equal(ok.status, 200)

    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': tokenA },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'TRAIN_STUDY' }),
    })

    const afterCommit = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/stance`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': tokenA },
      body: JSON.stringify({ intendedStance: 'LAY_LOW' }),
    })
    assert.equal(afterCommit.status, 409)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-2 #5 & MP-5: POST /api/mp/rooms/:id/commit resolves turn when all active players commit', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    const { body: r1 } = await createRoom(baseUrl, 'Player A')
    const roomId = r1.data.room.id
    const { body: bJoin } = await joinRoom(baseUrl, roomId, 'Player B')
    preparePlayingTurn(store, roomId)

    const c1 = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': r1.data.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'HARD_LABOR' }),
    })
    assert.equal(c1.status, 200)
    const c1Json = (await c1.json()) as { data: { allCommitted: boolean; resolved: boolean } }
    assert.equal(c1Json.data.allCommitted, false)
    assert.equal(c1Json.data.resolved, false)

    const c1Dup = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': r1.data.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'LAY_LOW' }),
    })
    assert.equal(c1Dup.status, 409)

    const c2 = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': bJoin.data!.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'LAY_LOW' }),
    })
    assert.equal(c2.status, 200)
    const c2Json = (await c2.json()) as {
      data: { allCommitted: boolean; resolved: boolean; myPrivate?: { currentMonth: number; committedStance: string | null } }
    }
    assert.equal(c2Json.data.allCommitted, true)
    assert.equal(c2Json.data.resolved, true)
    assert.equal(c2Json.data.myPrivate?.currentMonth, 1)
    assert.equal(c2Json.data.myPrivate?.committedStance, null)
    assert.equal(store.rooms.get(roomId)?.currentMonth, 1)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

for (const credential of ['missing', 'invalid', 'other room']) {
  test(`MP-7 rejects speed change with ${credential} credential`, async t => {
    const { server, baseUrl, store } = await startTestServer()
    t.after(() => { server.close() })
    const { body } = await createRoom(baseUrl)
    const headers = new Headers({ 'Content-Type': 'application/json' })
    if (credential === 'invalid') headers.set('X-Player-Token', 'bad')
    if (credential === 'other room') {
      const other = await createRoom(baseUrl, 'Other')
      headers.set('X-Player-Token', other.body.data.me.playerToken)
    }
    const res = await fetch(`${baseUrl}/api/mp/rooms/${body.data.room.id}/speed`, {
      method: 'PATCH', headers, body: JSON.stringify({ speed: 4 }),
    })
    assert.equal(res.status, 401)
  })
}

test('MP-7 all three readers see the last speed write, its author and timestamp', async t => {
  let now = new Date('2026-12-17T08:00:00Z')
  const { server, baseUrl } = await startTestServer(() => now)
  t.after(() => { server.close() })
  const { body: a } = await createRoom(baseUrl)
  const roomId = a.data.room.id
  const b = await joinRoom(baseUrl, roomId, 'B')
  const c = await joinRoom(baseUrl, roomId, 'C')
  const players = [a.data.me, b.body.data!.me, c.body.data!.me]
  const url = `${baseUrl}/api/mp/rooms/${roomId}`
  for (const [author, speed] of [[0, 4], [0, 16], [1, 1]]) {
    now = new Date(now.getTime() + 1000)
    const res = await fetch(url + '/speed', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': players[author].playerToken },
      body: JSON.stringify({ speed }),
    })
    assert.equal(res.status, 200)
    for (const player of players) {
      const poll = await fetch(url, { headers: { 'X-Player-Token': player.playerToken } })
      const { data: { room } } = await poll.json()
      assert.equal(room.sharedSpeed, speed)
      assert.equal(room.sharedSpeedUpdatedBy, players[author].id)
      assert.equal(room.sharedSpeedUpdatedAt, now.toISOString())
    }
  }
})

test('MP-2 #6 PATCH /api/mp/rooms/:id/speed validates 1|4|16 and updates sharedSpeed', async () => {
  const { server, baseUrl } = await startTestServer()
  try {
    const { body: r1 } = await createRoom(baseUrl, 'Player A')
    const roomId = r1.data.room.id
    const tokenA = r1.data.me.playerToken

    for (const invalid of [2, 3, 8, -1, 0, 17]) {
      const bad = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/speed`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': tokenA },
        body: JSON.stringify({ speed: invalid }),
      })
      assert.equal(bad.status, 400)
    }

    const ok = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/speed`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': tokenA },
      body: JSON.stringify({ speed: 16 }),
    })
    assert.equal(ok.status, 200)
    assert.equal(((await ok.json()) as { data: { sharedSpeed: number } }).data.sharedSpeed, 16)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-2 #7 POST /api/mp/rooms/:id/quickchat validates 6 preset codes and inserts message', async () => {
  const { server, baseUrl } = await startTestServer()
  try {
    const { body: r1 } = await createRoom(baseUrl, 'Player A')
    const roomId = r1.data.room.id
    const tokenA = r1.data.me.playerToken

    const send = (presetCode: string) => fetch(`${baseUrl}/api/mp/rooms/${roomId}/quickchat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': tokenA },
      body: JSON.stringify({ presetCode }),
    })
    for (const invalid of ['FREE_TEXT', 'constructor', 'toString']) assert.equal((await send(invalid)).status, 400)
    for (const valid of ['COME_HARD_LABOR', 'I_PICK_TRAIN_STUDY', 'I_PICK_SOCIALIZE', 'I_PICK_LAY_LOW', 'I_AM_AFK', 'WAIT_FOR_ME']) {
      assert.equal((await send(valid)).status, 201)
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-2 #8 POST /api/mp/rooms/:id/votekick handles self-vote (400), duplicate (409), 404, and tally without kicking', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    const { body: r1 } = await createRoom(baseUrl, 'Player A')
    const roomId = r1.data.room.id
    const { body: bJoin } = await joinRoom(baseUrl, roomId, 'Player B')
    const { body: cJoin } = await joinRoom(baseUrl, roomId, 'Player C')
    const idA = r1.data.me.id
    const idC = cJoin.data!.me.id

    const selfVote = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/votekick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': r1.data.me.playerToken },
      body: JSON.stringify({ targetPlayerId: idA }),
    })
    assert.equal(selfVote.status, 400)

    const missingTarget = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/votekick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': r1.data.me.playerToken },
      body: JSON.stringify({ targetPlayerId: 'non-existent' }),
    })
    assert.equal(missingTarget.status, 404)

    const v1 = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/votekick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': r1.data.me.playerToken },
      body: JSON.stringify({ targetPlayerId: idC }),
    })
    assert.equal(v1.status, 200)

    const dup = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/votekick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': r1.data.me.playerToken },
      body: JSON.stringify({ targetPlayerId: idC }),
    })
    assert.equal(dup.status, 409)

    const v2 = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/votekick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': bJoin.data!.me.playerToken },
      body: JSON.stringify({ targetPlayerId: idC }),
    })
    const v2Json = (await v2.json()) as { data: { votes: number; needed: number; passed: boolean } }
    assert.equal(v2Json.data.votes, 2)
    assert.equal(v2Json.data.needed, 2)
    assert.equal(v2Json.data.passed, true)
    assert.equal(store.players.get(idC)?.status, 'deceased')
    const second = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/votekick`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player-Token': r1.data.me.playerToken },
      body: JSON.stringify({ targetPlayerId: bJoin.data!.me.id }),
    })
    assert.equal(second.status, 200)
    const poll = await fetch(`${baseUrl}/api/mp/rooms/${roomId}`, {headers:{'X-Player-Token':r1.data.me.playerToken}})
    const {data} = await poll.json()
    assert.equal(data.room.status,'finished')
    assert.equal(data.soloState.player.name,'Player A')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-9 rejects ineligible votes and counts concurrent requests by one voter once', async t => {
  const { server, baseUrl, store } = await startTestServer()
  t.after(() => { server.close() })
  const { body: a } = await createRoom(baseUrl)
  const roomId = a.data.room.id
  const { body: b } = await joinRoom(baseUrl, roomId, 'B')
  await joinRoom(baseUrl, roomId, 'C')
  const voter = store.players.get(a.data.me.id)!
  const target = store.players.get(b.data!.me.id)!
  const vote = () => fetch(`${baseUrl}/api/mp/rooms/${roomId}/votekick`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
    body: JSON.stringify({ targetPlayerId: target.id }),
  })
  voter.status = 'released'
  assert.equal((await vote()).status, 409)
  voter.status = 'in_prison'
  target.committedStance = 'LAY_LOW'
  assert.equal((await vote()).status, 409)
  target.committedStance = null
  const responses = await Promise.all([vote(), vote()])
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409])
  assert.equal(store.votekicks.length, 1)
})

test('MP-2 #9 End-to-end 3-player room lifecycle flow across all 8 endpoints', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    const { body: a } = await createRoom(baseUrl, 'A')
    const roomId = a.data.room.id
    const { body: b } = await joinRoom(baseUrl, roomId, 'B')
    const { body: c } = await joinRoom(baseUrl, roomId, 'C')
    preparePlayingTurn(store, roomId)
    assert.equal(c.data?.room.status, 'playing')

    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/stance`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
      body: JSON.stringify({ intendedStance: 'HARD_LABOR' }),
    })
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/speed`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
      body: JSON.stringify({ speed: 4 }),
    })
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/quickchat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
      body: JSON.stringify({ presetCode: 'COME_HARD_LABOR' }),
    })

    for (const token of [a.data.me.playerToken, b.data!.me.playerToken, c.data!.me.playerToken]) {
      await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': token },
        body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'HARD_LABOR' }),
      })
    }

    const pollB = (await (
      await fetch(`${baseUrl}/api/mp/rooms/${roomId}`, {
        headers: { 'X-Player-Token': b.data!.me.playerToken },
      })
    ).json()) as { data: { room: { sharedSpeed: number }; recentChats: Array<{ presetCode: string }> } }
    assert.equal(pollB.data.room.sharedSpeed, 4)
    assert.equal(pollB.data.recentChats[0]?.presetCode, 'COME_HARD_LABOR')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-2 #10 CORS preflight exposes POST, PATCH and X-Player-Token header', async () => {
  const { server, baseUrl } = await startTestServer()
  try {
    const res = await fetch(`${baseUrl}/api/mp/rooms`, { method: 'OPTIONS' })
    assert.equal(res.status, 204)
    assert.ok(res.headers.get('access-control-allow-methods')?.includes('PATCH'))
    assert.ok(res.headers.get('access-control-allow-headers')?.includes('X-Player-Token'))
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-3 Option A: join and GET room work seamlessly with human-readable roomCode (case-insensitive)', async () => {
  const { server, baseUrl } = await startTestServer()
  try {
    const createRes = await fetch(`${baseUrl}/api/mp/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostName: 'Host' }),
    })
    const created = (await createRes.json()) as {
      data: { room: { id: string; roomCode: string }; me: { playerToken: string } }
    }
    const lowerCode = created.data.room.roomCode.toLowerCase()

    const joined = await joinRoom(baseUrl, lowerCode, 'Guest B')
    assert.equal(joined.res.status, 201)
    assert.equal(joined.body.data?.room.id, created.data.room.id)

    const polled = await fetch(`${baseUrl}/api/mp/rooms/${lowerCode}`, {
      headers: { 'X-Player-Token': joined.body.data!.me.playerToken },
    })
    assert.equal(polled.status, 200)
    const polledJson = (await polled.json()) as { data: { players: unknown[] } }
    assert.equal(polledJson.data.players.length, 2)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-4 #1 Server computes presenceStatus (active/idle/offline) from lastSeenAt', async () => {
  let currentNow = new Date('2026-12-17T08:00:00.000Z')
  const { server, baseUrl, store } = await startTestServer(() => currentNow)
  try {
    const { body: a } = await createRoom(baseUrl, 'A')
    const roomId = a.data.room.id
    const { body: b } = await joinRoom(baseUrl, roomId, 'B')
    const idB = b.data!.me.id

    const poll1 = (await (
      await fetch(`${baseUrl}/api/mp/rooms/${roomId}`, { headers: { 'X-Player-Token': a.data.me.playerToken } })
    ).json()) as { data: { players: Array<{ id: string; presenceStatus: string }> } }
    assert.equal(poll1.data.players.find(p => p.id === idB)?.presenceStatus, 'active')

    // 200s later -> B is idle (2-5m)
    store.players.get(idB)!.lastSeenAt = new Date(currentNow.getTime() - 200_000).toISOString()
    const poll2 = (await (
      await fetch(`${baseUrl}/api/mp/rooms/${roomId}`, { headers: { 'X-Player-Token': a.data.me.playerToken } })
    ).json()) as { data: { players: Array<{ id: string; presenceStatus: string }> } }
    assert.equal(poll2.data.players.find(p => p.id === idB)?.presenceStatus, 'idle')

    // 400s later -> B is offline (>=5m)
    store.players.get(idB)!.lastSeenAt = new Date(currentNow.getTime() - 400_000).toISOString()
    const poll3 = (await (
      await fetch(`${baseUrl}/api/mp/rooms/${roomId}`, { headers: { 'X-Player-Token': a.data.me.playerToken } })
    ).json()) as { data: { players: Array<{ id: string; presenceStatus: string }> } }
    assert.equal(poll3.data.players.find(p => p.id === idB)?.presenceStatus, 'offline')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-4 #2 Every MP endpoint (GET, PATCH stance, POST commit, POST votekick) updates lastSeenAt', async () => {
  let currentNow = new Date('2026-12-17T08:00:00.000Z')
  const { server, baseUrl, store } = await startTestServer(() => currentNow)
  try {
    const { body: a } = await createRoom(baseUrl, 'A')
    const roomId = a.data.room.id
    const idA = a.data.me.id
    const tokenA = a.data.me.playerToken
    const { body: b } = await joinRoom(baseUrl, roomId, 'B')
    preparePlayingTurn(store, roomId)
    const idB = b.data!.me.id

    currentNow = new Date('2026-12-17T08:01:00.000Z')
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}`, { headers: { 'X-Player-Token': tokenA } })
    assert.equal(store.players.get(idA)?.lastSeenAt, '2026-12-17T08:01:00.000Z')

    currentNow = new Date('2026-12-17T08:02:00.000Z')
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/stance`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': tokenA },
      body: JSON.stringify({ intendedStance: 'LAY_LOW' }),
    })
    assert.equal(store.players.get(idA)?.lastSeenAt, '2026-12-17T08:02:00.000Z')

    currentNow = new Date('2026-12-17T08:03:00.000Z')
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': tokenA },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'LAY_LOW' }),
    })
    assert.equal(store.players.get(idA)?.lastSeenAt, '2026-12-17T08:03:00.000Z')

    currentNow = new Date('2026-12-17T08:04:00.000Z')
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/votekick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': tokenA },
      body: JSON.stringify({ targetPlayerId: idB }),
    })
    assert.equal(store.players.get(idA)?.lastSeenAt, '2026-12-17T08:04:00.000Z')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-5 #1 Multi-month 3-player synchronous resolve advances month 1 -> 2 and resets stances', async () => {
  let currentNow = new Date('2026-12-17T08:00:00.000Z')
  const { server, baseUrl, store } = await startTestServer(() => currentNow)
  try {
    const { body: a } = await createRoom(baseUrl, 'A')
    const roomId = a.data.room.id
    const { body: b } = await joinRoom(baseUrl, roomId, 'B')
    const { body: c } = await joinRoom(baseUrl, roomId, 'C')
    preparePlayingTurn(store, roomId)
    const tokens = [a.data.me.playerToken, b.data!.me.playerToken, c.data!.me.playerToken]

    // Month 1
    currentNow = new Date('2026-12-17T08:05:00.000Z')
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': tokens[i]! },
        body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'HARD_LABOR' }),
      })
      const json = (await res.json()) as { data: { resolved: boolean; myPrivate?: { currentMonth: number } } }
      assert.equal(json.data.resolved, i === 2)
      if (i === 2) assert.equal(json.data.myPrivate?.currentMonth, 1)
    }

    assert.equal(store.rooms.get(roomId)?.currentTurnStartedAt, '2026-12-17T08:05:00.000Z')
    for (const p of await store.listPlayers(roomId)) {
      assert.equal(p.committedStance, null)
      assert.equal(p.currentMonth, 1)
    }

    prepareNextStanceTurn(store, roomId)
    // Month 2
    for (const token of tokens) {
      await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': token },
        body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'TRAIN_STUDY' }),
      })
    }
    assert.equal(store.rooms.get(roomId)?.currentMonth, 2)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-5 #2 Deceased player is skipped on subsequent turns while remaining 2 players resolve', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    const { body: a } = await createRoom(baseUrl, 'A')
    const roomId = a.data.room.id
    const { body: b } = await joinRoom(baseUrl, roomId, 'B')
    const { body: c } = await joinRoom(baseUrl, roomId, 'C')
    preparePlayingTurn(store, roomId)
    const idC = c.data!.me.id

    // Drop C's health to 1 so HARD_LABOR (-2) + decay causes death on month 1
    const recC = store.players.get(idC)!
    recC.privateState.stats.health = 1
    ;(recC.gameState as { player: { stats: { health: number } } }).player.stats.health = 1

    for (const token of [a.data.me.playerToken, b.data!.me.playerToken, c.data!.me.playerToken]) {
      await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': token },
        body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'HARD_LABOR' }),
      })
    }
    assert.equal(store.players.get(idC)?.status, 'deceased')
    assert.ok(store.players.get(idC)?.finalStats)

    prepareNextStanceTurn(store, roomId)
    // Month 2: only A and B commit -> resolves cleanly without waiting for C
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'LAY_LOW' }),
    })
    const bCommit2 = (await (
      await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': b.data!.me.playerToken },
        body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'LAY_LOW' }),
      })
    ).json()) as { data: { resolved: boolean; myPrivate?: { currentMonth: number } } }
    assert.equal(bCommit2.data.resolved, true)
    assert.equal(bCommit2.data.myPrivate?.currentMonth, 2)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-5 #3 Fallback rebuilds MpGameState gracefully when legacy row has gameState=null', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    const { body: a } = await createRoom(baseUrl, 'A')
    const roomId = a.data.room.id
    preparePlayingTurn(store, roomId)
    store.players.get(a.data.me.id)!.gameState = null

    const res = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'LAY_LOW' }),
    })
    assert.equal(res.status, 200)
    const json = (await res.json()) as { data: { resolved: boolean; myPrivate?: { currentMonth: number } } }
    assert.equal(json.data.resolved, true)
    assert.equal(json.data.myPrivate?.currentMonth, 1)
    assert.ok(store.players.get(a.data.me.id)?.gameState)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-6 #1 & #2: 3/3 HARD_LABOR grants +4 bonus funds while mixed stances grant 0 bonus', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    const { body: a } = await createRoom(baseUrl, 'A')
    const roomId = a.data.room.id
    const { body: b } = await joinRoom(baseUrl, roomId, 'B')
    const { body: c } = await joinRoom(baseUrl, roomId, 'C')
    preparePlayingTurn(store, roomId)
    const room = store.rooms.get(roomId)!
    const baseFunds = room.initialStats.funds
    const supportBonus = room.familySupport >= 2 ? 10 : 0

    // Month 1: 3/3 HARD_LABOR -> +15 base + 4 bonus (+ supportBonus)
    for (const token of [a.data.me.playerToken, b.data!.me.playerToken, c.data!.me.playerToken]) {
      await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': token },
        body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'HARD_LABOR' }),
      })
    }
    const afterM1 = store.players.get(a.data.me.id)!.privateState.stats.funds
    assert.equal(afterM1, baseFunds + 15 + 4 + supportBonus)

    prepareNextStanceTurn(store, roomId)
    // Month 2: mix (A & B HARD_LABOR, C LAY_LOW) -> +15 base only (no +4 bonus)
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'HARD_LABOR' }),
    })
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': b.data!.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'HARD_LABOR' }),
    })
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': c.data!.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'LAY_LOW' }),
    })
    const afterM2 = store.players.get(a.data.me.id)!.privateState.stats.funds
    assert.equal(afterM2, afterM1 + 15 + supportBonus)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP-6 #3 & #4: 2/2 active players (with 1 kicked) get +25% bonus; Shared Rep >=60/+1 and <=25/-1 apply', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    const { body: a } = await createRoom(baseUrl, 'A')
    const roomId = a.data.room.id
    const { body: b } = await joinRoom(baseUrl, roomId, 'B')
    const { body: c } = await joinRoom(baseUrl, roomId, 'C')
    preparePlayingTurn(store, roomId)

    // Mark C kicked and set A, B respect = 65 (avg >= 60 -> +1 shared rep)
    store.players.get(c.data!.me.id)!.status = 'kicked'
    for (const pid of [a.data.me.id, b.data!.me.id]) {
      const rec = store.players.get(pid)!
      rec.respect = 65
      rec.privateState.stats.respect = 65
      ;(rec.gameState as { player: { stats: { respect: number } } }).player.stats.respect = 65
    }

    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'SOCIALIZE' }),
    })
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': b.data!.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'SOCIALIZE' }),
    })

    // SOCIALIZE (+3) + Shared Stance (+1) + Shared Rep (+1) = +5 -> 65 + 5 = 70
    assert.equal(store.players.get(a.data.me.id)!.privateState.stats.respect, 70)

    prepareNextStanceTurn(store, roomId)
    // Now drop A, B respect to 20 (avg <= 25 -> -1 shared rep) and commit LAY_LOW (respect -1, shared rep -1 => -2)
    for (const pid of [a.data.me.id, b.data!.me.id]) {
      const rec = store.players.get(pid)!
      rec.respect = 20
      rec.privateState.stats.respect = 20
      ;(rec.gameState as { player: { stats: { respect: number } } }).player.stats.respect = 20
    }
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'LAY_LOW' }),
    })
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': b.data!.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'LAY_LOW' }),
    })
    assert.equal(store.players.get(a.data.me.id)!.privateState.stats.respect, 18)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP story & shop: month 1 triggers mandatory cell event, POST /choose resolves it, POST /buy enforces 1/month cap', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    const { body: a } = await createRoom(baseUrl, 'Host')
    const roomId = a.data.room.id
    const { body: b } = await joinRoom(baseUrl, roomId, 'Guest')
    preparePlayingTurn(store, roomId)
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/start`, {
      method: 'POST',
      headers: { 'X-Player-Token': a.data.me.playerToken },
    })

    // Resolve month 1
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'LAY_LOW' }),
    })
    const c2 = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': b.data!.me.playerToken },
      body: JSON.stringify({ expectedMonth: store.rooms.get(roomId)!.currentMonth, stance: 'LAY_LOW' }),
    })
    assert.equal(c2.status, 200)

    // Check Host has mandatory stage-1 cell event pending
    const stateRes = await fetch(`${baseUrl}/api/mp/rooms/${roomId}`, {
      headers: { 'X-Player-Token': a.data.me.playerToken },
    })
    const stateJson = (await stateRes.json()) as { data: { myPrivate: { pendingEventId: string | null; stats: { funds: number; health: number } } } }
    const pendingId = stateJson.data.myPrivate.pendingEventId
    assert.ok(pendingId && pendingId.startsWith('EVT_CELL_'), `Expected stage-1 cell event, got ${pendingId}`)

    // Resolve event via POST /choose
    const chooseRes = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/choose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
      body: JSON.stringify({ eventId: pendingId, choiceIndex: 0 }),
    })
    assert.equal(chooseRes.status, 200)
    const chooseJson = (await chooseRes.json()) as { data: { myPrivate: { pendingEventId: string | null } } }
    assert.equal(chooseJson.data.myPrivate.pendingEventId, null)

    // Ensure enough funds and buy medicine via POST /buy
    const rec = store.players.get(a.data.me.id)!
    const gs = rec.gameState as { player: { stats: { funds: number; health: number } } }
    gs.player.stats.funds = 200
    gs.player.stats.health = 60
    const buy1 = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
      body: JSON.stringify({ action: 'medicine' }),
    })
    assert.equal(buy1.status, 200)
    const buy1Json = (await buy1.json()) as { data: { myPrivate: { stats: { funds: number; health: number }; spentMonth: number } } }
    assert.equal(buy1Json.data.myPrivate.stats.funds, 170)
    assert.equal(buy1Json.data.myPrivate.stats.health, 65)
    assert.equal(buy1Json.data.myPrivate.spentMonth, 1)

    // Second buy same month rejected with 400
    const buy2 = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Token': a.data.me.playerToken },
      body: JSON.stringify({ action: 'medicine' }),
    })
    assert.equal(buy2.status, 400)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('MP round-2 fixes: mid-game leave & lethal buy finish 2-player room for solo handoff', async () => {
  const { server, baseUrl, store } = await startTestServer()
  try {
    // 1. Mid-game POST /leave finishes 2-player room immediately
    const { body: a } = await createRoom(baseUrl, 'HostLeave')
    const roomId = a.data.room.id
    const { body: b } = await joinRoom(baseUrl, roomId, 'GuestStay')
    await fetch(`${baseUrl}/api/mp/rooms/${roomId}/start`, {
      method: 'POST',
      headers: { 'X-Player-Token': a.data.me.playerToken },
    })
    const leaveRes = await fetch(`${baseUrl}/api/mp/rooms/${roomId}/forfeit`, {
      method: 'POST',
      headers: { 'X-Player-Token': a.data.me.playerToken },
    })
    assert.equal(leaveRes.status, 200)
    const guestState = await fetch(`${baseUrl}/api/mp/rooms/${roomId}`, {
      headers: { 'X-Player-Token': b.data!.me.playerToken },
    })
    const guestJson = (await guestState.json()) as { data: { room: { status: string }; soloState?: unknown } }
    assert.equal(guestJson.data.room.status, 'finished')
    assert.ok(guestJson.data.soloState, 'Remaining player should receive soloState handoff immediately')

    // 2. Lethal bm_hooch via POST /buy finishes 2-player room immediately
    const { body: c } = await createRoom(baseUrl, 'HostHooch')
    const roomId2 = c.data.room.id
    const { body: d } = await joinRoom(baseUrl, roomId2, 'GuestSurvivor')
    await fetch(`${baseUrl}/api/mp/rooms/${roomId2}/start`, {
      method: 'POST',
      headers: { 'X-Player-Token': c.data.me.playerToken },
    })
    const recC = store.players.get(c.data.me.id)!
    const gsC = recC.gameState as { player: { stats: { health: number; funds: number } } }
    gsC.player.stats.health = 4
    gsC.player.stats.funds = 200
    const buyHooch = await fetch(`${baseUrl}/api/mp/rooms/${roomId2}/buy`, {
      method: 'POST',
      headers: { 'X-Player-Token': c.data.me.playerToken },
      body: JSON.stringify({ action: 'bm_hooch' }),
    })
    assert.equal(buyHooch.status, 200)
    assert.equal(store.rooms.get(roomId2)?.status, 'finished')
    void d
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
