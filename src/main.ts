import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApi } from './adapters/in/http.js'
import { FileCatalogStore } from './adapters/out/fileCatalogStore.js'
import { FileSaveStore } from './adapters/out/fileSaveStore.js'
import { Sha256TokenHasher } from './adapters/out/sha256TokenHasher.js'
import { GameApiService } from './application/gameApiService.js'

const distDir = dirname(fileURLToPath(import.meta.url))
const rootDir = dirname(distDir)

const port = Number(process.env.PORT ?? 3001)
const host = process.env.HOST ?? '127.0.0.1'
const dataDir = process.env.DATA_DIR ?? join(rootDir, 'data')
const savesDir = process.env.SAVES_DIR ?? join(rootDir, 'saves')
const corsOrigin = process.env.CORS_ORIGIN

const service = new GameApiService(
  new FileCatalogStore(dataDir),
  new FileSaveStore(savesDir),
  new Sha256TokenHasher(),
)
const api = createApi(service, { corsOrigin })
api.listen(port, host, () => console.log(`API listening on http://${host}:${port}`))
