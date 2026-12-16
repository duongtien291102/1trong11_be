import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApi } from './adapters/in/http.js'
import { FileCatalogStore } from './adapters/out/fileCatalogStore.js'
import { FileSaveStore } from './adapters/out/fileSaveStore.js'
import { GameApiService } from './application/gameApiService.js'

const distDir = dirname(fileURLToPath(import.meta.url))
const rootDir = dirname(distDir)

const port = Number(process.env.PORT ?? 3001)
const host = process.env.HOST ?? '127.0.0.1'
const dataDir = process.env.DATA_DIR ?? join(rootDir, 'data')
const savesDir = process.env.SAVES_DIR ?? join(rootDir, 'saves')

const service = new GameApiService(new FileCatalogStore(dataDir), new FileSaveStore(savesDir))
const api = createApi(service)
api.listen(port, host, () => console.log(`API listening on http://${host}:${port}`))
