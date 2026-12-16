import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { GameApiService } from '../../application/gameApiService.js'
import { MAX_SAVE_BYTES } from '../../domain/gameData.js'

function sendJson(response: ServerResponse, status: number, body: unknown, cacheControl = 'no-store') {
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', cacheControl)
  response.writeHead(status).end(JSON.stringify(body))
}

function readBody(request: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let aborted = false
    request.on('data', (chunk: Buffer) => {
      if (aborted) return
      total += chunk.length
      if (total > maxBytes) {
        aborted = true
        reject(new Error('PAYLOAD_TOO_LARGE'))
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (!aborted) resolve(Buffer.concat(chunks).toString('utf8'))
    })
    request.on('error', err => {
      if (!aborted) reject(err)
    })
  })
}

export function createApi(service?: GameApiService) {
  return createServer(async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS')
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type')

    if (request.method === 'OPTIONS') {
      response.writeHead(204).end()
      return
    }

    const url = new URL(request.url ?? '/', 'http://localhost')
    const pathname = url.pathname

    try {
      if (request.method === 'GET' && pathname === '/api/health') {
        sendJson(response, 200, { status: 'ok', version: '2.3' })
        return
      }

      if (service && request.method === 'GET' && pathname === '/api/catalog') {
        const catalog = await service.getCatalog()
        sendJson(response, 200, catalog, 'public, max-age=300')
        return
      }

      if (service && pathname.startsWith('/api/saves/')) {
        const id = decodeURIComponent(pathname.slice('/api/saves/'.length))
        if (request.method === 'GET') {
          const result = await service.getSave(id)
          if (result.status === 'invalid_id') {
            sendJson(response, 400, { error: 'INVALID_SAVE_ID' })
            return
          }
          if (result.status === 'not_found') {
            sendJson(response, 404, { error: 'SAVE_NOT_FOUND' })
            return
          }
          response.setHeader('Content-Type', 'application/json; charset=utf-8')
          response.setHeader('Cache-Control', 'no-store')
          response.writeHead(200).end(result.data)
          return
        }

        if (request.method === 'PUT') {
          let rawBody = ''
          try {
            rawBody = await readBody(request, MAX_SAVE_BYTES)
          } catch (err: unknown) {
            if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
              sendJson(response, 413, { error: 'PAYLOAD_TOO_LARGE' })
              return
            }
            throw err
          }

          const result = await service.putSave(id, rawBody)
          if (result.status === 'invalid_id') {
            sendJson(response, 400, { error: 'INVALID_SAVE_ID' })
            return
          }
          if (result.status === 'too_large') {
            sendJson(response, 413, { error: 'PAYLOAD_TOO_LARGE' })
            return
          }
          if (result.status === 'invalid_payload') {
            sendJson(response, 400, { error: 'INVALID_SAVE_PAYLOAD' })
            return
          }
          sendJson(response, 200, { ok: true, id: result.id })
          return
        }
      }

      sendJson(response, 404, { error: 'NOT_FOUND' })
    } catch {
      sendJson(response, 500, { error: 'INTERNAL_SERVER_ERROR' })
    }
  })
}
