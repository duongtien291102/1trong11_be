import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createApi, type ApiOptions } from '../src/adapters/in/http.js'
import { FileCatalogStore } from '../src/adapters/out/fileCatalogStore.js'
import { FileSaveStore } from '../src/adapters/out/fileSaveStore.js'
import { Sha256TokenHasher } from '../src/adapters/out/sha256TokenHasher.js'
import { GameApiService } from '../src/application/gameApiService.js'

function startServer(service?: GameApiService, options?: ApiOptions) {
  const api = createApi(service, options)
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

test('unregistered routes return a JSON 404 with security headers', async () => {
  const server = await startServer()
  try {
    const response = await fetch(`${server.url}/unregistered`)
    assert.equal(response.status, 404)
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(response.headers.get('x-frame-options'), 'DENY')
    assert.deepEqual(await response.json(), { error: 'NOT_FOUND' })
  } finally {
    await server.close()
  }
})

test('GET /api/health and GET /api/catalog return canonical v2.3 data', async () => {
  const dataDir = fileURLToPath(new URL('../data', import.meta.url))
  const savesDir = await mkdtemp(join(tmpdir(), '1trong11-saves-'))
  const service = new GameApiService(
    new FileCatalogStore(dataDir),
    new FileSaveStore(savesDir),
    new Sha256TokenHasher(),
  )
  const server = await startServer(service)
  try {
    const healthRes = await fetch(`${server.url}/api/health`)
    assert.equal(healthRes.status, 200)
    assert.deepEqual(await healthRes.json(), { status: 'ok', version: '2.4-draft' })

    const catRes = await fetch(`${server.url}/api/catalog`)
    assert.equal(catRes.status, 200)
    const catalog = (await catRes.json()) as {
      version: string
      countries: unknown[]
      crimes: unknown[]
      events: Array<{ tags?: unknown }>
      micros: unknown[]
      ambient: unknown[]
      passive: unknown[]
      seasonal: unknown[]
      sources: unknown[]
      facts: Array<{ collectionStatus: string }>
      endings: Array<{ id: string }>
      policy: Record<string, unknown>
      tuningNotes?: unknown
    }
    assert.equal(catalog.version, '2.4-draft')
    assert.equal(catalog.countries.length, 4)
    assert.equal(catalog.crimes.length, 30)
    assert.equal(catalog.events.length, 49)
    assert.ok(catalog.events.every(e => Array.isArray(e.tags)))
    assert.deepEqual([catalog.micros.length,catalog.ambient.length,catalog.passive.length,catalog.seasonal.length],[80,80,32,16])
    assert.equal(catalog.sources.length, 18)
    assert.equal(catalog.facts.length, 48)
    assert.ok(catalog.facts.every(f => f.collectionStatus === 'DONE'))
    assert.equal(catalog.endings.length, 6)
    assert.equal('tuningNotes' in catalog, false)
    assert.ok(catalog.policy.default)
  } finally {
    await server.close()
    await rm(savesDir, { recursive: true, force: true })
  }
})

test('PUT/GET /api/saves/:id enforces token, 64KB size limit, and rate limit', async () => {
  const dataDir = fileURLToPath(new URL('../data', import.meta.url))
  const savesDir = await mkdtemp(join(tmpdir(), '1trong11-saves-'))
  const service = new GameApiService(
    new FileCatalogStore(dataDir),
    new FileSaveStore(savesDir),
    new Sha256TokenHasher(),
  )
  const server = await startServer(service, { rateLimitMax: 4, rateLimitWindowMs: 60_000 })
  try {
    const badIdRes = await fetch(`${server.url}/api/saves/ab`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    assert.equal(badIdRes.status, 400)

    const token = 'secret-save-token-123456'
    const validSave = {
      version: '2.3',
      seed: 'test-seed',
      player: { id: 'player', countryId: 'VN' },
      npcs: [{ id: 'US' }, { id: 'SV' }, { id: 'NO' }],
    }
    const putRes = await fetch(`${server.url}/api/saves/client-1234`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Save-Token': token },
      body: JSON.stringify(validSave),
    })
    assert.equal(putRes.status, 200)
    assert.deepEqual(await putRes.json(), { ok: true, id: 'client-1234' })

    // Missing or wrong token returns 403
    const noTokenRes = await fetch(`${server.url}/api/saves/client-1234`)
    assert.equal(noTokenRes.status, 403)
    const wrongTokenRes = await fetch(`${server.url}/api/saves/client-1234`, {
      headers: { 'X-Save-Token': 'wrong-save-token-999999' },
    })
    assert.equal(wrongTokenRes.status, 403)

    // Matching token returns 200
    const getRes = await fetch(`${server.url}/api/saves/client-1234`, {
      headers: { 'X-Save-Token': token },
    })
    assert.equal(getRes.status, 200)
    assert.deepEqual(await getRes.json(), validSave)

    // Oversized > 64KB returns 413
    const hugeBody = JSON.stringify({ ...validSave, pad: 'x'.repeat(70 * 1024) })
    const bigRes = await fetch(`${server.url}/api/saves/client-1234`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Save-Token': token },
      body: hugeBody,
    })
    assert.equal(bigRes.status, 413)

    // Exceeding rateLimitMax (3) returns 429
    const r3 = await fetch(`${server.url}/api/saves/client-1234`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Save-Token': token },
      body: JSON.stringify(validSave),
    })
    assert.equal(r3.status, 200)
    const r4 = await fetch(`${server.url}/api/saves/client-1234`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Save-Token': token },
      body: JSON.stringify(validSave),
    })
    assert.equal(r4.status, 429)
  } finally {
    await server.close()
    await rm(savesDir, { recursive: true, force: true })
  }
})
