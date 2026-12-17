import { randomInt, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApi } from './adapters/in/http.js'
import { FileCatalogStore } from './adapters/out/fileCatalogStore.js'
import { FileSaveStore } from './adapters/out/fileSaveStore.js'
import { Sha256TokenHasher } from './adapters/out/sha256TokenHasher.js'
import {
  readSupabaseConfigFromEnv,
  SupabaseMultiplayerStore,
} from './adapters/out/supabaseMultiplayerStore.js'
import { GameApiService } from './application/gameApiService.js'
import { MultiplayerService } from './application/multiplayerService.js'

const distDir = dirname(fileURLToPath(import.meta.url))
const rootDir = dirname(distDir)

function loadEnvFile(filePath: string) {
  if (!existsSync(filePath)) return
  for (const rawLine of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq === -1) continue
    const key = line.slice(0, eq).trim()
    const val = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '')
    if (!(key in process.env)) process.env[key] = val
  }
}

loadEnvFile(join(rootDir, '.env'))

const port = Number(process.env.PORT ?? 3001)
const host = process.env.HOST ?? '127.0.0.1'
const dataDir = process.env.DATA_DIR ?? join(rootDir, 'data')
const savesDir = process.env.SAVES_DIR ?? join(rootDir, 'saves')
const corsOrigin = process.env.CORS_ORIGIN

const catalogStore = new FileCatalogStore(dataDir)
const tokenHasher = new Sha256TokenHasher()
const service = new GameApiService(catalogStore, new FileSaveStore(savesDir), tokenHasher)

let multiplayerService: MultiplayerService | undefined
if (process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY) {
  const mpStore = new SupabaseMultiplayerStore(readSupabaseConfigFromEnv(process.env))
  multiplayerService = new MultiplayerService(mpStore, catalogStore, tokenHasher, {
    rng: () => randomInt(0, 1_000_000) / 1_000_000,
    randomUuid: () => randomUUID(),
  })
}

const api = createApi(service, { corsOrigin, multiplayerService })
api.listen(port, host, () => console.log(`API listening on http://${host}:${port}`))
