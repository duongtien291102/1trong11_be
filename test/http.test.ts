import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createApi } from '../src/adapters/in/http.js'

test('unregistered routes return a JSON 404', async (t) => {
  const api = createApi()
  api.listen(0, '127.0.0.1')
  await once(api, 'listening')
  t.after(() => new Promise<void>((resolve) => api.close(() => resolve())))

  const address = api.address()
  assert.ok(address && typeof address !== 'string')
  const response = await fetch(`http://127.0.0.1:${address.port}/unregistered`)
  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), { error: 'NOT_FOUND' })
})
