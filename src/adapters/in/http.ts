import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { GameApiService } from '../../application/gameApiService.js'
import { MpError, type MultiplayerService } from '../../application/multiplayerService.js'
import { MAX_SAVE_BYTES } from '../../domain/gameData.js'

export interface ApiOptions {
  corsOrigin?: string
  rateLimitMax?: number
  rateLimitWindowMs?: number
  multiplayerService?: MultiplayerService
}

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

function clientIp(request: IncomingMessage): string {
  const fwd = request.headers['x-forwarded-for']
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0]!.trim()
  }
  return request.socket.remoteAddress ?? 'unknown'
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = ''
  try {
    raw = await readBody(request, 16_384)
  } catch (err: unknown) {
    if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
      throw new MpError(413, 'BAD_REQUEST', 'Payload quá lớn.')
    }
    throw err
  }
  if (!raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new MpError(400, 'BAD_REQUEST', 'Body phải là JSON object.')
    }
    return parsed as Record<string, unknown>
  } catch (err) {
    if (err instanceof MpError) throw err
    throw new MpError(400, 'BAD_REQUEST', 'JSON body không hợp lệ.')
  }
}

function sendMpError(response: ServerResponse, err: MpError) {
  sendJson(response, err.status, {
    ok: false,
    error: {
      code: err.code,
      message: err.message,
      ...(err.details ? { details: err.details } : {}),
    },
  })
}

export function createApi(service?: GameApiService, options: ApiOptions = {}) {
  const mpService = options.multiplayerService
  const allowedOrigins = options.corsOrigin
    ? options.corsOrigin.split(',').map(s => s.trim()).filter(Boolean)
    : null
  const limitMax = options.rateLimitMax ?? 25
  const limitWindowMs = options.rateLimitWindowMs ?? 60_000
  const buckets = new Map<string, { count: number; resetAt: number }>()

  function checkRateLimit(ip: string): boolean {
    const now = Date.now()
    if (buckets.size > 1000) {
      for (const [k, b] of buckets) {
        if (b.resetAt <= now) buckets.delete(k)
      }
    }
    const entry = buckets.get(ip)
    if (!entry || entry.resetAt <= now) {
      buckets.set(ip, { count: 1, resetAt: now + limitWindowMs })
      return true
    }
    if (entry.count >= limitMax) return false
    entry.count++
    return true
  }

  return createServer(async (request, response) => {
    const origin = request.headers.origin
    if (!allowedOrigins) {
      response.setHeader('Access-Control-Allow-Origin', '*')
    } else if (origin && allowedOrigins.includes(origin)) {
      response.setHeader('Access-Control-Allow-Origin', origin)
      response.setHeader('Vary', 'Origin')
    }
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, OPTIONS')
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Save-Token, X-Player-Token')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('X-Frame-Options', 'DENY')
    response.setHeader('Referrer-Policy', 'no-referrer')

    if (request.method === 'OPTIONS') {
      response.writeHead(204).end()
      return
    }

    const url = new URL(request.url ?? '/', 'http://localhost')
    const pathname = url.pathname

    try {
      if (request.method === 'GET' && pathname === '/api/health') {
        sendJson(response, 200, { status: 'ok', version: '2.4' })
        return
      }

      if (service && request.method === 'GET' && pathname === '/api/catalog') {
        const catalog = await service.getCatalog()
        sendJson(response, 200, catalog, 'public, max-age=300')
        return
      }

      if (service && pathname.startsWith('/api/saves/')) {
        const id = decodeURIComponent(pathname.slice('/api/saves/'.length))
        const rawToken = request.headers['x-save-token']
        const token = typeof rawToken === 'string' ? rawToken : undefined

        if (request.method === 'GET') {
          const result = await service.getSave(id, token)
          if (result.status === 'invalid_id') {
            sendJson(response, 400, { error: 'INVALID_SAVE_ID' })
            return
          }
          if (result.status === 'forbidden') {
            sendJson(response, 403, { error: 'FORBIDDEN_SAVE_TOKEN' })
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
          if (!checkRateLimit(clientIp(request))) {
            response.setHeader('Retry-After', String(Math.ceil(limitWindowMs / 1000)))
            sendJson(response, 429, { error: 'RATE_LIMITED' })
            return
          }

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

          const result = await service.putSave(id, rawBody, token)
          if (result.status === 'invalid_id') {
            sendJson(response, 400, { error: 'INVALID_SAVE_ID' })
            return
          }
          if (result.status === 'forbidden') {
            sendJson(response, 403, { error: 'FORBIDDEN_SAVE_TOKEN' })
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

      if (mpService && pathname.startsWith('/api/mp/')) {
        const rawPlayerToken = request.headers['x-player-token']
        const playerToken = typeof rawPlayerToken === 'string' ? rawPlayerToken : undefined

        if (request.method === 'POST' && pathname === '/api/mp/rooms') {
          const body = await readJsonBody(request)
          const data = await mpService.createRoom(body.hostName)
          sendJson(response, 201, { ok: true, data })
          return
        }

        const roomMatch = /^\/api\/mp\/rooms\/([^/]+)(?:\/(join|start|leave|kick|forfeit|stance|commit|choose|buy|speed|quickchat|votekick|dilemma|transfer|outside))?$/.exec(
          pathname,
        )
        if (roomMatch) {
          const roomId = decodeURIComponent(roomMatch[1]!)
          const action = roomMatch[2]

          if (request.method === 'POST' && action === 'forfeit') {
            const data = await mpService.forfeitRoom(roomId, playerToken)
            sendJson(response, 200, { ok: true, data })
            return
          }
          if (request.method === 'POST' && (action === 'start' || action === 'leave' || action === 'kick')) {
            const body = action === 'kick' ? await readJsonBody(request) : {}
            const data = await mpService.lobbyAction(roomId, playerToken, action, body.targetPlayerId)
            sendJson(response, 200, { ok: true, data })
            return
          }

          if (request.method === 'GET' && !action) {
            const data = await mpService.getRoomState(roomId, playerToken)
            sendJson(response, 200, { ok: true, data })
            return
          }
          if (request.method === 'POST' && action === 'join') {
            const body = await readJsonBody(request)
            const data = await mpService.joinRoom(roomId, body.playerName)
            sendJson(response, 201, { ok: true, data })
            return
          }
          if (request.method === 'PATCH' && action === 'stance') {
            const body = await readJsonBody(request)
            const data = await mpService.setIntendedStance(roomId, playerToken, body.intendedStance)
            sendJson(response, 200, { ok: true, data })
            return
          }
          if (request.method === 'POST' && action === 'commit') {
            const body = await readJsonBody(request)
            const data = await mpService.commitStance(roomId, playerToken, body.stance, body.expectedMonth)
            sendJson(response, 200, { ok: true, data })
            return
          }
          if (request.method === 'POST' && action === 'choose') {
            const body = await readJsonBody(request)
            const data = await mpService.chooseEvent(roomId, playerToken, body.eventId, body.choiceIndex)
            sendJson(response, 200, { ok: true, data })
            return
          }
          if (request.method === 'POST' && action === 'buy') {
            const body = await readJsonBody(request)
            const data = await mpService.buyItem(roomId, playerToken, body.action)
            sendJson(response, 200, { ok: true, data })
            return
          }
          if (request.method === 'PATCH' && action === 'speed') {
            const body = await readJsonBody(request)
            const data = await mpService.setSharedSpeed(roomId, playerToken, body.speed)
            sendJson(response, 200, { ok: true, data })
            return
          }
          if (request.method === 'POST' && action === 'quickchat') {
            const body = await readJsonBody(request)
            const data = await mpService.sendQuickChat(roomId, playerToken, body.presetCode)
            sendJson(response, 201, { ok: true, data })
            return
          }
          if (request.method === 'POST' && action === 'votekick') {
            const body = await readJsonBody(request)
            const data = await mpService.voteKick(roomId, playerToken, body.targetPlayerId)
            sendJson(response, 200, { ok: true, data })
            return
          }
          if (request.method === 'POST' && action === 'dilemma') {
            const body = await readJsonBody(request)
            const data = await mpService.submitDilemmaChoice(roomId, playerToken, body.choiceId)
            sendJson(response, 200, { ok: true, data })
            return
          }
          if (request.method === 'POST' && action === 'transfer') {
            const body = await readJsonBody(request)
            const data = await mpService.transferInmateResource(roomId, playerToken, body.targetPlayerId, body.action)
            sendJson(response, 200, { ok: true, data })
            return
          }
          if (request.method === 'POST' && action === 'outside') {
            const body = await readJsonBody(request)
            const data = await mpService.performOutsideAction(roomId, playerToken, body.action, body.targetPlayerId)
            sendJson(response, 200, { ok: true, data })
            return
          }
        }
      }

      sendJson(response, 404, { error: 'NOT_FOUND' })
    } catch (err) {
      if (err instanceof MpError) {
        sendMpError(response, err)
        return
      }
      sendJson(response, 500, { error: 'INTERNAL_SERVER_ERROR' })
    }
  })
}
