import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readSupabaseConfigFromEnv, SupabaseMultiplayerStore } from '../dist/adapters/out/supabaseMultiplayerStore.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const envPath = path.resolve(__dirname, '../.env')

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
const testCode = `SMK${Date.now().toString(36).slice(-5).toUpperCase()}`

let createdId = null
try {
  console.log('1. INSERT mp_rooms...')
  const created = await store.createRoom({
    roomCode: testCode,
    seed: `SMOKE-${Date.now()}`,
    countryId: 'VN',
    crimeId: 'FRAUD',
    sentenceTotal: 72,
    initialStats: { health: 75, sanity: 70, rehab: 55, respect: 20, funds: 400 },
    familySupport: 2,
  })
  createdId = created.id
  console.log('   OK id =', createdId, 'roomCode =', created.roomCode)

  console.log('2. SELECT mp_rooms...')
  const fetched = await store.getRoomById(createdId)
  if (!fetched || fetched.roomCode !== testCode) {
    throw new Error('SELECT verification failed: room mismatch')
  }
  console.log('   OK verified roomCode =', fetched.roomCode)

  const pubKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim()
  if (pubKey && !pubKey.includes('replace_me')) {
    console.log('3. RLS check with SUPABASE_PUBLISHABLE_KEY...')
    const rlsRes = await fetch(`${config.url}/rest/v1/mp_rooms?id=eq.${encodeURIComponent(createdId)}`, {
      headers: {
        apikey: pubKey,
        Authorization: `Bearer ${pubKey}`,
      },
    })
    if (rlsRes.ok) {
      const rows = await rlsRes.json()
      if (Array.isArray(rows) && rows.length > 0) {
        throw new Error(`RLS check FAILED: publishable key read ${rows.length} row(s)`)
      }
    }
    console.log('   OK RLS blocked publishable key (status =', rlsRes.status + ')')
  } else {
    console.log('3. RLS check skipped (SUPABASE_PUBLISHABLE_KEY not set)')
  }

  console.log('SMOKE TEST PASS')
} finally {
  if (createdId) {
    console.log('4. DELETE smoke test row...')
    const delRes = await fetch(`${config.url}/rest/v1/mp_rooms?id=eq.${encodeURIComponent(createdId)}`, {
      method: 'DELETE',
      headers: {
        apikey: config.secretKey,
        Authorization: `Bearer ${config.secretKey}`,
      },
    })
    if (!delRes.ok) {
      console.error('   WARN cleanup failed:', delRes.status, await delRes.text())
    } else {
      console.log('   OK cleaned up row', createdId)
    }
  }
}
