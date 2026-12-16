import { createServer } from 'node:http'

export function createApi() {
  return createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    response.setHeader('Cache-Control', 'no-store')

    response.writeHead(404).end(JSON.stringify({ error: 'NOT_FOUND' }))
  })
}
