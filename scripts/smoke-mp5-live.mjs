import fs from 'node:fs'
import path from 'node:path'
import { randomInt, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { FileCatalogStore } from '../dist/adapters/out/fileCatalogStore.js'
import { Sha256TokenHasher } from '../dist/adapters/out/sha256TokenHasher.js'
import { readSupabaseConfigFromEnv, SupabaseMultiplayerStore } from '../dist/adapters/out/supabaseMultiplayerStore.js'
import { MultiplayerService } from '../dist/application/multiplayerService.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const envPath = path.resolve(__dirname, '../.env')
const dataDir = path.resolve(__dirname, '../data')

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq === -1) continue
    const key = line.slice(0, eq).trim()
    const val = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '')
    if (!(key in process.env)) process.env[key] = val
  }
}

loadDotEnv(envPath)
const config = readSupabaseConfigFromEnv(process.env)
const store = new SupabaseMultiplayerStore(config)
const service = new MultiplayerService(store, new FileCatalogStore(dataDir), new Sha256TokenHasher(), {
  rng: () => randomInt(0, 1_000_000) / 1_000_000,
  randomUuid: () => randomUUID(),
})

let roomId = null
try {
  console.log('1. Create room (Host A)...')
  const a = await service.createRoom('SmokeHostA')
  roomId = a.room.id
  console.log('   OK roomCode =', a.room.roomCode)

  console.log('2. Join B & C...')
  const b = await service.joinRoom(roomId, 'SmokePlayerB')
  const c = await service.joinRoom(roomId, 'SmokePlayerC')
  if (c.room.status !== 'playing') throw new Error('Expected room.status === playing after 3rd join')

  console.log('3. Commit 3 stances...')
  const c1 = await service.commitStance(roomId, a.me.playerToken, 'HARD_LABOR')
  const c2 = await service.commitStance(roomId, b.me.playerToken, 'TRAIN_STUDY')
  const c3 = await service.commitStance(roomId, c.me.playerToken, 'LAY_LOW')
  if (!c3.resolved || c3.myPrivate?.currentMonth !== 1) {
    throw new Error('Expected turn resolve to advance currentMonth to 1')
  }
  console.log('   OK resolved=true, currentMonth=1, committedStance reset =', c3.myPrivate.committedStance === null)

  console.log('MP-5 LIVE SMOKE TEST PASS')
} finally {
  if (roomId) {
    await fetch(`${config.url}/rest/v1/mp_rooms?id=eq.${encodeURIComponent(roomId)}`, {
      method: 'DELETE',
      headers: {
        apikey: config.secretKey,
        Authorization: `Bearer ${config.secretKey}`,
      },
    })
    console.log('4. Cleaned up room', roomId)
  }
}
