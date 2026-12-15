/**
 * Wire protocol between relay and browser.
 *
 * Cold load: GET /api/board → gzipped snapshot JSON.
 * Live:      WS /ws?since=V → binary frames, each a gzipped JSON message:
 *   snap: { t:'snap', v, at, solUsd, cats, dexes, tokens: [ [...static, ...dyn], ... ] }
 *   d:    { t:'d', v, at, solUsd, up: [[id, ...dyn]], add: [[...static, ...dyn]], rm: [id], dexes? }
 *   static = [id, mint, symbol, name, imageUrl, catIdx, createdAtSec]
 *   dyn    = [priceUsd, marketCapUsd, volume24Usd, txns24, change5m, change1h,
 *             change6h, change24h, quoteReserveUsd, poolCount, bestDexIdx]
 * Positions are the protocol — only ever append new fields.
 */
export type Settings = { clip: number; unit: 'SOL' | 'USD'; maxImpactPct: number }

export type Category = 'meme' | 'rwa' | 'major'

export type BoardToken = {
  id: number
  mint: string
  symbol: string
  name: string
  imageUrl: string
  category: Category
  createdAt: number | null
  priceUsd: number | null
  marketCapUsd: number | null
  volume24Usd: number
  txns24: number
  change5m: number | null
  change1h: number | null
  change6h: number | null
  change24h: number | null
  quoteReserveUsd: number | null
  poolCount: number
  bestDex: string | null
}

export type BoardState = {
  version: number
  at: number
  solUsd: number | null
  dexes: string[]
  tokens: Map<number, BoardToken>
}

export const EMPTY_BOARD: BoardState = { version: 0, at: 0, solUsd: null, dexes: [], tokens: new Map() }

const CATS: Category[] = ['meme', 'rwa', 'major']

export type PoolRow = {
  address: string
  dex: string
  name: string
  reserveUsd: number | null
  quoteReserveUsd: number | null
  priceUsd: number | null
  volume24Usd: number
  share: number
}

export type ExitStep = {
  multiple: number
  bagTokens: number
  exitImpactPct: number
  receivedUsd: number
  realizedMultiple: number
}

/** What the token panel reads — both a board row (no pools yet) and the detail payload fit. */
export type TokenNumbers = {
  mint: string
  symbol: string
  name: string
  imageUrl?: string
  category?: string
  bestDex?: string | null
  bestPool?: { address: string; dex: string; reserveUsd: number; share: number } | null
  priceUsd: number | null
  marketCapUsd: number | null
  fdvUsd: number | null
  volume24Usd: number
  entryImpactPct: number | null
  capacityClip: number | null
  poolCount: number
  pools: PoolRow[]
}

export type TokenDetail = { token: TokenNumbers; exits: ExitStep[] }

/** A board token enriched with the visitor's clip math (computed client-side). */
export type Row = BoardToken & {
  ageHours: number | null
  entryImpactPct: number | null
  capacityClip: number | null
  fits: boolean
  measured: boolean
  fdvUsd: number | null
  pools: PoolRow[]
}

const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function tupleToToken(tuple: unknown[], dexes: string[]): BoardToken {
  const catIdx = Number(tuple[5] ?? 0)
  const createdSec = Number(tuple[6] ?? 0)
  return {
    id: Number(tuple[0]),
    mint: String(tuple[1] ?? ''),
    symbol: String(tuple[2] ?? ''),
    name: String(tuple[3] ?? ''),
    imageUrl: String(tuple[4] ?? ''),
    category: CATS[catIdx] ?? 'meme',
    createdAt: createdSec > 0 ? createdSec * 1000 : null,
    priceUsd: numOrNull(tuple[7]),
    marketCapUsd: numOrNull(tuple[8]),
    volume24Usd: numOrNull(tuple[9]) ?? 0,
    txns24: numOrNull(tuple[10]) ?? 0,
    change5m: numOrNull(tuple[11]),
    change1h: numOrNull(tuple[12]),
    change6h: numOrNull(tuple[13]),
    change24h: numOrNull(tuple[14]),
    quoteReserveUsd: numOrNull(tuple[15]),
    poolCount: numOrNull(tuple[16]) ?? 0,
    bestDex: tuple[17] != null && Number(tuple[17]) >= 0 ? (dexes[Number(tuple[17])] ?? null) : null,
  }
}

function applyDyn(token: BoardToken, dyn: unknown[], dexes: string[]): BoardToken {
  return {
    ...token,
    priceUsd: numOrNull(dyn[0]),
    marketCapUsd: numOrNull(dyn[1]),
    volume24Usd: numOrNull(dyn[2]) ?? 0,
    txns24: numOrNull(dyn[3]) ?? 0,
    change5m: numOrNull(dyn[4]),
    change1h: numOrNull(dyn[5]),
    change6h: numOrNull(dyn[6]),
    change24h: numOrNull(dyn[7]),
    quoteReserveUsd: numOrNull(dyn[8]),
    poolCount: numOrNull(dyn[9]) ?? 0,
    bestDex: dyn[10] != null && Number(dyn[10]) >= 0 ? (dexes[Number(dyn[10])] ?? null) : null,
  }
}

type WireMsg = {
  t?: string
  v?: number
  at?: number
  solUsd?: number | null
  dexes?: string[]
  tokens?: unknown[][]
  up?: unknown[][]
  add?: unknown[][]
  rm?: number[]
}

export function applyWire(msg: unknown, state: BoardState | null): BoardState | null {
  const m = msg as WireMsg
  if (!m || typeof m !== 'object') return state

  if (m.t === 'snap' || m.t === 'd') {
    if (m.t === 'd' && !state) return state // a delta before any snapshot is useless
    const base: BoardState = state ?? EMPTY_BOARD
    const dexes = m.dexes ? [...m.dexes] : base.dexes
    const tokens = m.t === 'snap' ? new Map<number, BoardToken>() : new Map(base.tokens)
    for (const tuple of m.tokens ?? []) {
      const token = tupleToToken(tuple, dexes)
      tokens.set(token.id, token)
    }
    for (const tuple of m.add ?? []) {
      const token = tupleToToken(tuple, dexes)
      tokens.set(token.id, token)
    }
    for (const tuple of m.up ?? []) {
      const id = Number(tuple[0])
      const prev = tokens.get(id)
      if (prev) tokens.set(id, applyDyn(prev, tuple.slice(1), dexes))
    }
    for (const id of m.rm ?? []) tokens.delete(Number(id))
    return {
      version: Number(m.v ?? base.version),
      at: Number(m.at ?? Date.now()),
      solUsd: numOrNull(m.solUsd) ?? base.solUsd,
      dexes,
      tokens,
    }
  }
  return state
}

async function getText(url: string): Promise<string> {
  const response = await fetch(url, { cache: 'no-store' })
  const body = await response.text()
  if (!response.ok) {
    let message = `request failed (${response.status})`
    try {
      const parsed = JSON.parse(body) as { error?: string }
      if (parsed.error) message = parsed.error
    } catch {
      /* not JSON */
    }
    throw new Error(message)
  }
  return body
}

export async function fetchBoard(): Promise<BoardState> {
  const text = await getText('/api/board')
  const state = applyWire(JSON.parse(text), null)
  if (!state) throw new Error('bad board payload')
  return state
}

export async function fetchToken(mint: string, s: Settings): Promise<TokenDetail> {
  const params = new URLSearchParams({
    clip: String(s.clip),
    unit: s.unit,
    maxImpactPct: String(s.maxImpactPct),
  })
  const text = await getText(`/api/token/${encodeURIComponent(mint)}?${params}`)
  return JSON.parse(text) as TokenDetail
}

/**
 * Where the delta socket lives. Dev (and a same-origin deploy) uses `/ws` on the page's host;
 * set `VITE_WS_URL` (e.g. `wss://sp.frogr.io/ws`) to move the socket to its own domain.
 */
const WS_URL = (import.meta.env.VITE_WS_URL ?? '').trim().replace(/\/+$/, '')

/** Open the delta socket. Every frame is a gzipped JSON message. */
export function openSocket(opts: {
  since: number | null
  onMessage: (msg: unknown) => void
  onOpen?: () => void
  onClose?: () => void
}): WebSocket {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  const query = opts.since ? `?since=${opts.since}` : ''
  const target = WS_URL || `${proto}://${location.host}/ws`
  const ws = new WebSocket(`${target}${query}`)
  ws.binaryType = 'arraybuffer'
  ws.onopen = () => opts.onOpen?.()
  ws.onclose = () => opts.onClose?.()
  ws.onerror = () => {
    /* the close handler does the reconnect */
  }
  ws.onmessage = (event) => {
    void (async () => {
      try {
        const data = event.data as ArrayBuffer | string
        let text: string
        if (typeof data === 'string') {
          text = data
        } else {
          const DS = (globalThis as { DecompressionStream?: new (format: string) => TransformStream }).DecompressionStream
          if (!DS) return
          const stream = new Response(data).body!.pipeThrough(new DS('gzip'))
          text = await new Response(stream).text()
        }
        opts.onMessage(JSON.parse(text))
      } catch (error) {
        console.error('ws frame', error)
      }
    })()
  }
  return ws
}
