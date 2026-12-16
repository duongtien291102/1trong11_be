import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createApi } from '../src/adapters/in/http.js'
import { FileCatalogStore } from '../src/adapters/out/fileCatalogStore.js'
import { FileSaveStore } from '../src/adapters/out/fileSaveStore.js'
import { GameApiService } from '../src/application/gameApiService.js'

function startServer(service?: GameApiService) {
  const api = createApi(service)
  return new Promise<{ url: string; close: () => Promise<void> }>(resolve => {
    api.listen(0, '127.0.0.1', () => {
      const addr = api.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise(done => api.close(() => done())),
      })
    })
  })
}

test('unregistered routes return a JSON 404', async () => {
  const server = await startServer()
  try {
    const response = await fetch(`${server.url}/unregistered`)
    assert.equal(response.status, 404)
    assert.deepEqual(await response.json(), { error: 'NOT_FOUND' })
  } finally {
    await server.close()
  }
})

test('GET /api/health and GET /api/catalog return canonical v2.3 data', async () => {
  const dataDir = fileURLToPath(new URL('../data', import.meta.url))
  const savesDir = await mkdtemp(join(tmpdir(), '1trong11-saves-'))
  const service = new GameApiService(new FileCatalogStore(dataDir), new FileSaveStore(savesDir))
  const server = await startServer(service)
  try {
    const healthRes = await fetch(`${server.url}/api/health`)
    assert.equal(healthRes.status, 200)
    assert.deepEqual(await healthRes.json(), { status: 'ok', version: '2.3' })

    const catRes = await fetch(`${server.url}/api/catalog`)
    assert.equal(catRes.status, 200)
    const catalog = (await catRes.json()) as {
      version: string
      countries: unknown[]
      crimes: unknown[]
      events: unknown[]
      micros: unknown[]
      sources: unknown[]
      policy: Record<string, unknown>
    }
    assert.equal(catalog.version, '2.3')
    assert.equal(catalog.countries.length, 4)
    assert.equal(catalog.crimes.length, 30)
    assert.equal(catalog.events.length, 38)
    assert.equal(catalog.micros.length, 12)
    assert.equal(catalog.sources.length, 8)
    assert.ok(catalog.policy.default)
  } finally {
    await server.close()
    await rm(savesDir, { recursive: true, force: true })
  }
})

test('PUT/GET /api/saves/:id validates id, size, and persists save', async () => {
  const dataDir = fileURLToPath(new URL('../data', import.meta.url))
  const savesDir = await mkdtemp(join(tmpdir(), '1trong11-saves-'))
  const service = new GameApiService(new FileCatalogStore(dataDir), new FileSaveStore(savesDir))
  const server = await startServer(service)
  try {
    const badIdRes = await fetch(`${server.url}/api/saves/ab`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    assert.equal(badIdRes.status, 400)

    const validSave = {
      version: '2.3',
      seed: 'test-seed',
      player: { id: 'player', countryId: 'VN' },
      npcs: [{ id: 'US' }, { id: 'SV' }, { id: 'NO' }],
    }
    const putRes = await fetch(`${server.url}/api/saves/client-1234`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validSave),
    })
    assert.equal(putRes.status, 200)
    assert.deepEqual(await putRes.json(), { ok: true, id: 'client-1234' })

    const getRes = await fetch(`${server.url}/api/saves/client-1234`)
    assert.equal(getRes.status, 200)
    assert.deepEqual(await getRes.json(), validSave)

    const hugeBody = JSON.stringify({ ...validSave, pad: 'x'.repeat(270 * 1024) })
    const bigRes = await fetch(`${server.url}/api/saves/client-1234`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: hugeBody,
    })
    assert.equal(bigRes.status, 413)
  } finally {
    await server.close()
    await rm(savesDir, { recursive: true, force: true })
  }
})
