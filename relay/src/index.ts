/**
 * Clip Screener relay.
 *
 * Owns the CoinGecko key, the shared universe collector, and the delivery layer:
 *   GET /api/board       — gzipped snapshot of the whole universe (cold load)
 *   GET /api/token/:mint — pools + exit plan for one token (built from memory)
 *   WS  /ws?since=N      — delta stream (gzipped JSON, binary frames)
 *
 * The browser only ever talks to this process. No request here calls CoinGecko.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { WebSocketServer, WebSocket } from 'ws'

const here = dirname(fileURLToPath(import.meta.url))
config({ path: resolve(here, '../.env'), quiet: true })

import { cgConfigured } from './coingecko.js'
import {
  boardSnapshot,
  deltasSince,
  onPublish,
  startUniverse,
  tokenDetail,
  universeStats,
  type ClipRequest,
} from './universe.js'

const PORT = Number(process.env.PORT ?? 8791)
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

function json(res: ServerResponse, body: unknown, status = 200): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  res.end(payload)
}

function clipRequest(input: Record<string, unknown>): ClipRequest | string {
  const clip = Number(input.clip)
  const maxImpactPct = Number(input.maxImpactPct ?? 3)
  const unit = input.unit === 'USD' ? 'USD' : 'SOL'
  if (!Number.isFinite(clip) || clip <= 0) return 'clip must be a positive number'
  if (!Number.isFinite(maxImpactPct) || maxImpactPct <= 0 || maxImpactPct > 50)
    return 'maxImpactPct must be between 0 and 50'
  return { clip, unit, maxImpactPct }
}

async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)

  if (url.pathname === '/api/health') {
    json(res, {
      ok: true,
      coingecko: cgConfigured() ? 'configured' : 'missing',
      at: Date.now(),
      universe: universeStats(),
    })
    return
  }

  // Cold load: the whole universe as one gzipped snapshot. ETag = snapshot version.
  if (url.pathname === '/api/board') {
    const snap = boardSnapshot()
    const etag = `"v${snap.v}"`
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { etag, 'cache-control': 'public, max-age=5' })
      res.end()
      return
    }
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-encoding': 'gzip',
      'content-length': snap.buf.length,
      etag,
      'cache-control': 'public, max-age=5',
    })
    res.end(snap.buf)
    return
  }

  // One token: pools + exit projection, built from the universe (no CoinGecko call).
  if (url.pathname.startsWith('/api/token/')) {
    const mint = decodeURIComponent(url.pathname.slice('/api/token/'.length)).trim()
    if (!MINT_RE.test(mint)) {
      json(res, { error: 'bad mint' }, 400)
      return
    }
    const clip = clipRequest(Object.fromEntries(url.searchParams))
    if (typeof clip === 'string') {
      json(res, { error: clip }, 400)
      return
    }
    const detail = tokenDetail(mint, clip)
    if (!detail) {
      json(res, { error: 'token not in the universe yet' }, 404)
      return
    }
    json(res, detail)
    return
  }

  json(res, { error: 'not found' }, 404)
}

const server = createServer((req, res) => {
  handler(req, res).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'request failed'
    console.error('[relay]', message)
    if (!res.headersSent) json(res, { error: message }, 502)
  })
})

/* ── WebSocket delivery: compressed delta frames, one buffer per tick ─────── */

const wss = new WebSocketServer({ noServer: true })
const clients = new Set<WebSocket>()

type Pinged = WebSocket & { isAlive?: boolean }

wss.on('connection', (ws: WebSocket, _req: IncomingMessage, since?: number | null) => {
  const client = ws as Pinged
  client.isAlive = true
  ws.on('pong', () => {
    client.isAlive = true
  })

  const missed = typeof since === 'number' ? deltasSince(since) : null
  if (missed === null) {
    ws.send(boardSnapshot().buf)
  } else if (missed.length > 0) {
    for (const buf of missed) {
      if (ws.readyState === WebSocket.OPEN) ws.send(buf)
    }
  }

  clients.add(ws)
  ws.on('close', () => clients.delete(ws))
  ws.on('error', () => clients.delete(ws))
})

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  if (url.pathname !== '/ws') {
    socket.destroy()
    return
  }
  const raw = url.searchParams.get('since')
  const since = raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : null
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req, since)
  })
})

onPublish((buf) => {
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 1_000_000) ws.send(buf)
  }
})

const heartbeat = setInterval(() => {
  for (const ws of clients) {
    const client = ws as Pinged
    if (client.isAlive === false) {
      ws.terminate()
      clients.delete(ws)
      continue
    }
    client.isAlive = false
    ws.ping()
  }
}, 20_000)
heartbeat.unref()

startUniverse()

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[relay] listening http://127.0.0.1:${PORT}  coingecko=${cgConfigured() ? 'configured' : 'missing'}`)
})
