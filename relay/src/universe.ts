/**
 * The shared universe.
 *
 * One background collector (discovery → pool registry → 30s pool refresh) builds a
 * snapshot; every visitor is served the same in-memory snapshot over HTTP (cold load)
 * or WS (deltas). Requests never call CoinGecko.
 *
 * Wire tuples (positions are part of the protocol — push a new field at the END only):
 *   static(t) = [id, mint, symbol, name, imageUrl, catIdx, createdAtSec]
 *   dyn(t)    = [priceUsd, marketCapUsd, volume24Usd, txns24, change5m, change1h,
 *                change6h, change24h, quoteReserveUsd, poolCount, bestDexIdx]
 *   snapshot tuple = [...static, ...dyn]
 *   delta.up entry = [id, ...dyn]
 *   delta.add entry = [...static, ...dyn]
 * cats = ['meme', 'rwa', 'major']; dexes is a dex slug table shared by the snapshot.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { cg, type MegafilterRow } from './coingecko.js'
import { BLOCKED_MINTS, loadDirectory, type MintKind } from './directory.js'
import {
  classifyToken,
  coinCategories,
  discoverRows,
  matchRwa,
  memeSide,
  parsePool,
  rwaIndex,
  solUsd as fetchSolUsd,
  tokenPools,
  MIN_POOL_RESERVE_USD,
  type TokenCategory,
} from './market.js'
import { quoteSideUsd, entryImpactPct, exitProjection, EXIT_MULTIPLES, type ExitStep } from './impact.js'

const CATS = ['meme', 'rwa', 'major'] as const

const num = (value: string | number | null | undefined): number | null => {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}
const snum = (value: string | number | null | undefined): number | null => {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

type Pool = {
  address: string
  mint: string
  dex: string
  name: string
  reserveUsd: number | null
  volume24Usd: number
  txns24: number
  priceUsd: number | null
  change5m: number | null
  change1h: number | null
  change6h: number | null
  change24h: number | null
  createdAt: number | null
  updatedAt: number
  seenAt: number
}

type Token = {
  id: number
  mint: string
  symbol: string
  name: string
  imageUrl: string | null
  category: TokenCategory
  coinId: string | null
  createdAt: number | null
  priceUsd: number | null
  metaMcap: number | null
  metaFdv: number | null
  rowMcap: number | null
  rowFdv: number | null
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
  poolAddrs: string[]
  lastSeenAt: number
  metaAt: number
  catAt: number
  iconAt: number
  pubStatic: string | null
  pubDyn: string | null
}

/** Once a token shows the fake-liquidity signature it stays out (volumes flap). */
const TRAP_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'trapped-mints.json')
const trappedMints = new Set<string>(
  (() => {
    try {
      return existsSync(TRAP_FILE) ? (JSON.parse(readFileSync(TRAP_FILE, 'utf8')) as string[]) : []
    } catch {
      return []
    }
  })(),
)
let trapSaveTimer: ReturnType<typeof setTimeout> | null = null
function markTrapped(mint: string): void {
  if (trappedMints.has(mint)) return
  trappedMints.add(mint)
  if (trapSaveTimer) return
  trapSaveTimer = setTimeout(() => {
    trapSaveTimer = null
    try {
      mkdirSync(dirname(TRAP_FILE), { recursive: true })
      writeFileSync(TRAP_FILE, JSON.stringify([...trappedMints]))
    } catch {
      /* best effort */
    }
  }, 2_000)
}

/** Tokens below this market cap are dust — never published to the board. */
const MIN_MCAP_USD = 1_000

const tokens = new Map<string, Token>()
const pools = new Map<string, Pool>()
const enumQueue: string[] = []
const enumQueued = new Set<string>()

let nextId = 1
let version = 0
let solUsdNow: number | null = null
let solUsdPublished: number | null = null
let dexesDirty = false
const dexes: string[] = []
const dexIndex = new Map<string, number>()
const pendingRemoves: number[] = []
const ring: Array<{ v: number; buf: Buffer }> = []
const RING_MAX = 120
const listeners = new Set<(buf: Buffer, v: number) => void>()
let snapCache: { v: number; buf: Buffer } | null = null

function dexId(dex: string | null): number {
  if (!dex) return -1
  let i = dexIndex.get(dex)
  if (i === undefined) {
    i = dexes.length
    dexes.push(dex)
    dexIndex.set(dex, i)
    dexesDirty = true
  }
  return i
}

const roundPrice = (v: number | null): number | null => (v == null ? null : Number(v.toPrecision(4)))
const roundUsd = (v: number | null): number | null => (v == null ? null : Math.round(v))
const roundPct = (v: number | null): number | null => (v == null ? null : Math.round(v * 100) / 100)

const catIdx = (c: TokenCategory): number => CATS.indexOf(c as (typeof CATS)[number])

function staticTuple(t: Token): Array<string | number | null> {
  return [
    t.id,
    t.mint,
    t.symbol,
    t.name,
    t.imageUrl ?? '',
    catIdx(t.category),
    t.createdAt ? Math.floor(t.createdAt / 1000) : 0,
  ]
}

function dynTuple(t: Token): Array<number | null> {
  return [
    roundPrice(t.priceUsd),
    roundUsd(t.marketCapUsd),
    roundUsd(t.volume24Usd),
    Math.round(t.txns24),
    roundPct(t.change5m),
    roundPct(t.change1h),
    roundPct(t.change6h),
    roundPct(t.change24h),
    roundUsd(t.quoteReserveUsd),
    t.poolCount,
    dexId(t.bestDex),
  ]
}

/* ── state mutation ─────────────────────────────────────────────────────── */

function ensureToken(mint: string, symbol: string, now: number): Token {
  let t = tokens.get(mint)
  if (!t) {
    t = {
      id: nextId,
      mint,
      symbol,
      name: symbol,
      imageUrl: null,
      category: 'meme',
      coinId: null,
      createdAt: null,
      priceUsd: null,
      metaMcap: null,
      metaFdv: null,
      rowMcap: null,
      rowFdv: null,
      marketCapUsd: null,
      volume24Usd: 0,
      txns24: 0,
      change5m: null,
      change1h: null,
      change6h: null,
      change24h: null,
      quoteReserveUsd: null,
      poolCount: 0,
      bestDex: null,
      poolAddrs: [],
      lastSeenAt: now,
      metaAt: 0,
      catAt: 0,
      iconAt: 0,
      pubStatic: null,
      pubDyn: null,
    }
    nextId += 1
    tokens.set(mint, t)
    if (!enumQueued.has(mint)) {
      enumQueued.add(mint)
      enumQueue.push(mint)
    }
  }
  return t
}

/**
 * Fake-liquidity trap: a pool reporting millions in reserve while almost nothing
 * trades. On-chain the quote vault holds a few SOL and the token side is priced at
 * a self-set number (e.g. the "MONERO" copies: 6.5M tokens vs 3.6 SOL in vault).
 */
function isLiquidityTrap(t: Token): boolean {
  const q = t.quoteReserveUsd ?? 0
  return q > 5_000_000 && t.volume24Usd < q * 0.1
}

function removeToken(t: Token): void {
  tokens.delete(t.mint)
  if (t.pubStatic !== null) pendingRemoves.push(t.id)
  for (const addr of t.poolAddrs) pools.delete(addr)
}

function applyPoolRow(p: Pool, raw: MegafilterRow, priceUsd: number | null): void {
  const a = raw.attributes
  p.reserveUsd = num(a.reserve_in_usd)
  p.volume24Usd = num(a.volume_usd?.h24) ?? 0
  const tx = a.transactions?.h24
  p.txns24 = (tx?.buys ?? 0) + (tx?.sells ?? 0)
  p.priceUsd = priceUsd
  const pc = a.price_change_percentage
  p.change5m = snum(pc?.m5)
  p.change1h = snum(pc?.h1)
  p.change6h = snum(pc?.h6)
  p.change24h = snum(pc?.h24)
  if (a.pool_created_at) {
    const created = Date.parse(a.pool_created_at)
    if (Number.isFinite(created)) p.createdAt = created
  }
}

function upsertPool(address: string, mint: string, dex: string, name: string, createdAt: number | null): Pool {
  let p = pools.get(address)
  if (!p) {
    p = {
      address,
      mint,
      dex,
      name,
      reserveUsd: null,
      volume24Usd: 0,
      txns24: 0,
      priceUsd: null,
      change5m: null,
      change1h: null,
      change6h: null,
      change24h: null,
      createdAt,
      updatedAt: 0,
      seenAt: 0,
    }
    pools.set(address, p)
  }
  return p
}

/** Recompute a token's aggregates from its pools. */
function recompute(t: Token): void {
  let quote = 0
  let vol = 0
  let tx = 0
  let usable = 0
  let best: Pool | null = null
  let lead: Pool | null = null
  for (const addr of t.poolAddrs) {
    const p = pools.get(addr)
    if (!p) continue
    vol += p.volume24Usd
    tx += p.txns24
    if (!lead || p.volume24Usd > lead.volume24Usd) lead = p
    if (p.reserveUsd !== null && p.reserveUsd >= MIN_POOL_RESERVE_USD) {
      const side = quoteSideUsd(p.reserveUsd)
      if (side !== null) quote += side
      usable += 1
      if (!best || (p.reserveUsd ?? 0) > (best.reserveUsd ?? 0)) best = p
    }
  }
  t.volume24Usd = vol
  t.txns24 = tx
  t.quoteReserveUsd = quote > 0 ? quote : null
  t.poolCount = usable
  t.bestDex = best?.dex ?? null
  if (lead) {
    if (lead.priceUsd) t.priceUsd = lead.priceUsd
    t.change5m = lead.change5m
    t.change1h = lead.change1h
    t.change6h = lead.change6h
    t.change24h = lead.change24h
    if (lead.createdAt) t.createdAt = lead.createdAt
  }
  t.marketCapUsd = t.metaMcap ?? t.rowMcap ?? t.metaFdv ?? t.rowFdv ?? null
}

/* ── publishing: one gzip buffer per tick, fanned out to every socket ────── */

function publishNow(): void {
  const up: unknown[][] = []
  const add: unknown[][] = []
  for (const t of tokens.values()) {
    if (t.category === 'stable' || t.quoteReserveUsd === null || BLOCKED_MINTS.has(t.mint) || mintDir?.get(t.mint) === 'stable') continue
    if (isLiquidityTrap(t)) markTrapped(t.mint)
    if (trappedMints.has(t.mint) || (t.marketCapUsd ?? 0) < MIN_MCAP_USD) continue
    const stat = staticTuple(t)
    const dyn = dynTuple(t)
    const sKey = JSON.stringify(stat)
    const dKey = JSON.stringify(dyn)
    if (t.pubStatic !== sKey) {
      add.push([...stat, ...dyn])
      t.pubStatic = sKey
      t.pubDyn = dKey
    } else if (t.pubDyn !== dKey) {
      up.push([t.id, ...dyn])
      t.pubDyn = dKey
    }
  }
  const rm = pendingRemoves.splice(0, pendingRemoves.length)
  const solChanged = solUsdNow !== solUsdPublished
  if (up.length === 0 && add.length === 0 && rm.length === 0 && !solChanged) return

  version += 1
  const msg: Record<string, unknown> = {
    t: 'd',
    v: version,
    at: Date.now(),
    solUsd: solUsdNow,
    up,
    add,
    rm,
  }
  if (dexesDirty) {
    msg.dexes = [...dexes]
    dexesDirty = false
  }
  solUsdPublished = solUsdNow
  const buf = gzipSync(JSON.stringify(msg))
  ring.push({ v: version, buf })
  if (ring.length > RING_MAX) ring.shift()
  snapCache = null
  for (const cb of listeners) cb(buf, version)
}

export function boardSnapshot(): { v: number; buf: Buffer } {
  if (!snapCache || snapCache.v !== version) {
    const list: unknown[][] = []
    for (const t of tokens.values()) {
      if (t.category === 'stable' || t.quoteReserveUsd === null || BLOCKED_MINTS.has(t.mint) || mintDir?.get(t.mint) === 'stable') continue
      if (isLiquidityTrap(t)) markTrapped(t.mint)
      if (trappedMints.has(t.mint) || (t.marketCapUsd ?? 0) < MIN_MCAP_USD) continue
      list.push([...staticTuple(t), ...dynTuple(t)])
    }
    const msg = {
      t: 'snap',
      v: version,
      at: Date.now(),
      solUsd: solUsdNow,
      cats: [...CATS],
      dexes: [...dexes],
      tokens: list,
    }
    snapCache = { v: version, buf: gzipSync(JSON.stringify(msg)) }
  }
  return { v: version, buf: snapCache.buf }
}

/** Buffered deltas after `since` — null when the client has to take a fresh snapshot. */
export function deltasSince(since: number): Buffer[] | null {
  if (since === version) return []
  if (since > version || since < 0) return null
  const missed = ring.filter((d) => d.v > since && d.v <= version)
  if (missed.length !== version - since) return null
  return missed.map((d) => d.buf)
}

export function onPublish(cb: (buf: Buffer, v: number) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function universeStats(): Record<string, unknown> {
  let shown = 0
  let noQ = 0
  let noMcap = 0
  let lowMcap = 0
  let stable = 0
  let trap = 0
  for (const t of tokens.values()) {
    if (t.category === 'stable' || mintDir?.get(t.mint) === 'stable') stable += 1
    else if (t.quoteReserveUsd === null) noQ += 1
    else if (BLOCKED_MINTS.has(t.mint) || trappedMints.has(t.mint) || isLiquidityTrap(t)) trap += 1
    else if (t.marketCapUsd == null) noMcap += 1
    else if (t.marketCapUsd < MIN_MCAP_USD) lowMcap += 1
    else shown += 1
  }
  return {
    tokens: tokens.size,
    shown,
    noQ,
    noMcap,
    lowMcap,
    stable,
    trap,
    pools: pools.size,
    version,
    solUsd: solUsdNow,
    pendingEnum: enumQueue.length,
    at: snapCache ? Date.now() : Date.now(),
  }
}

/* ── the collector loops ─────────────────────────────────────────────────── */

let discovering = false
async function discoveryTick(): Promise<void> {
  if (discovering) return
  discovering = true
  try {
    const rows = await discoverRows()
    const now = Date.now()
    const touched = new Set<string>()
    for (const raw of rows) {
      const parsed = parsePool(raw)
      if (!parsed || parsed.reserveUsd === null) continue
      const side = memeSide(parsed)
      if (!side) continue
      if (mintDir?.get(side.mint) === 'stable') continue
      const p = upsertPool(parsed.address, side.mint, parsed.dex, parsed.name, parsed.createdAt)
      applyPoolRow(p, raw, side.priceUsd)
      p.updatedAt = now
      p.seenAt = now

      const t = ensureToken(side.mint, side.symbol, now)
      if (!t.poolAddrs.includes(parsed.address)) t.poolAddrs.push(parsed.address)
      t.lastSeenAt = now
      if (!t.createdAt && parsed.createdAt) t.createdAt = parsed.createdAt
      const rowMcap = num(raw.attributes.market_cap_usd)
      if (rowMcap !== null && rowMcap > 0) t.rowMcap = rowMcap
      const rowFdv = num(raw.attributes.fdv_usd)
      if (rowFdv !== null && rowFdv > 0) t.rowFdv = rowFdv
      touched.add(side.mint)
    }
    for (const mint of touched) {
      const t = tokens.get(mint)
      if (t) recompute(t)
    }
  } catch (error) {
    console.error('[universe] discovery:', error instanceof Error ? error.message : error)
  } finally {
    discovering = false
  }
}

let enumerating = false
async function enumerationTick(): Promise<void> {
  if (enumerating) return
  const mint = enumQueue[0]
  if (!mint) return
  enumQueue.shift()
  enumerating = true
  try {
    const list = await tokenPools(mint)
    enumQueued.delete(mint)
    const t = tokens.get(mint)
    if (t) {
      const now = Date.now()
      for (const parsed of list) {
        const p = upsertPool(parsed.address, mint, parsed.dex, parsed.name, parsed.createdAt)
        p.reserveUsd = parsed.reserveUsd
        p.volume24Usd = parsed.volume24Usd
        p.priceUsd = parsed.baseMint === mint ? parsed.basePriceUsd : parsed.quotePriceUsd
        p.updatedAt = now
        p.seenAt = now
        if (!t.poolAddrs.includes(parsed.address)) t.poolAddrs.push(parsed.address)
      }
      recompute(t)
    }
  } catch {
    enumQueued.delete(mint)
    if (tokens.has(mint)) {
      // put it back at the tail so a 429 doesn't lose the token's pool enumeration
      if (!enumQueued.has(mint)) {
        enumQueued.add(mint)
        enumQueue.push(mint)
      }
    }
  } finally {
    enumerating = false
  }
}

let refreshing = false
async function refreshTick(): Promise<void> {
  if (refreshing) return
  refreshing = true
  try {
    const sol = await fetchSolUsd().catch(() => null)
    if (sol !== null && sol > 0) solUsdNow = sol

    const addrs = [...pools.keys()]
    const touched = new Set<string>()
    for (let i = 0; i < addrs.length; i += 50) {
      const chunk = addrs.slice(i, i + 50)
      try {
        const body = await cg<{ data: MegafilterRow[] }>(
          `/onchain/networks/solana/pools/multi/${chunk.join(',')}`,
          25_000,
        )
        const now = Date.now()
        for (const raw of body.data ?? []) {
          const parsed = parsePool(raw)
          if (!parsed) continue
          const p = pools.get(parsed.address)
          if (!p) continue
          const side = memeSide(parsed)
          if (!side) continue
          applyPoolRow(p, raw, side.priceUsd)
          p.updatedAt = now
          p.seenAt = now
          touched.add(p.mint)
        }
      } catch (error) {
        console.error('[universe] pool refresh:', error instanceof Error ? error.message : error)
      }
    }
    for (const mint of touched) {
      const t = tokens.get(mint)
      if (t) recompute(t)
    }
  } finally {
    refreshing = false
  }
}

type MultiTokenRow = {
  attributes?: {
    address?: string
    name?: string
    symbol?: string
    image_url?: string | null
    coingecko_coin_id?: string | null
    market_cap_usd?: string | null
    fdv_usd?: string | null
  }
}

/* ── icons: CoinGecko sometimes has no logo for a fresh mint; Jupiter and the
   pump.fun CDN usually do (pump redirects unknown mints to a placeholder). */
const iconQueue: string[] = []
const iconQueued = new Set<string>()

function queueIcon(mint: string): void {
  if (!iconQueued.has(mint)) {
    iconQueued.add(mint)
    iconQueue.push(mint)
  }
}

let iconBusy = false
async function iconTick(): Promise<void> {
  if (iconBusy) return
  const mint = iconQueue[0]
  if (!mint) return
  iconQueue.shift()
  iconQueued.delete(mint)
  iconBusy = true
  try {
    const t = tokens.get(mint)
    if (!t || t.imageUrl) return
    let url: string | null = null
    try {
      const res = await fetch(`https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(mint)}`, {
        signal: AbortSignal.timeout(5_000),
      })
      if (res.ok) {
        const list = (await res.json()) as Array<{ icon?: string | null }>
        const icon = Array.isArray(list) ? list[0]?.icon : null
        if (typeof icon === 'string' && /^https?:\/\//.test(icon)) url = icon
      }
    } catch {
      /* jupiter miss */
    }
    if (!url) {
      try {
        const res = await fetch(`https://images.pump.fun/coin-image/${encodeURIComponent(mint)}?variant=96x96`, {
          redirect: 'follow',
          signal: AbortSignal.timeout(6_000),
        })
        const final = res.url ?? ''
        if (res.ok && final && !final.includes('placeholder')) url = final
      } catch {
        /* pump cdn miss */
      }
    }
    t.iconAt = Date.now()
    if (url && tokens.has(mint)) t.imageUrl = url
  } finally {
    iconBusy = false
  }
}

let metaBusy = false
async function metaTick(): Promise<void> {
  if (metaBusy) return
  metaBusy = true
  try {
    const now = Date.now()
    const due: string[] = []
    for (const t of tokens.values()) {
      if (t.category === 'stable') continue
      if (t.metaAt === 0 || now - t.metaAt > 30 * 60_000) {
        due.push(t.mint)
        if (due.length >= 50) break
      }
    }
    if (due.length === 0) return

    let body: { data?: MultiTokenRow[] }
    try {
      body = await cg<{ data?: MultiTokenRow[] }>(
        `/onchain/networks/solana/tokens/multi/${due.join(',')}`,
        30 * 60_000,
      )
    } catch {
      return
    }
    const seen = new Set<string>()
    for (const row of body.data ?? []) {
      const a = row.attributes ?? {}
      const addr = String(a.address ?? '')
      const t = tokens.get(addr)
      if (!t) continue
      seen.add(addr)
      if (a.name) t.name = String(a.name)
      if (a.symbol) t.symbol = String(a.symbol)
      if (typeof a.image_url === 'string' && /^https?:\/\//.test(a.image_url)) t.imageUrl = a.image_url
      const coinId = typeof a.coingecko_coin_id === 'string' && a.coingecko_coin_id ? a.coingecko_coin_id : null
      if (coinId !== t.coinId) {
        t.coinId = coinId
        t.catAt = 0
      }
      const mc = num(a.market_cap_usd)
      if (mc !== null && mc > 0) t.metaMcap = mc
      const fd = num(a.fdv_usd)
      if (fd !== null && fd > 0) t.metaFdv = fd
      t.metaAt = now
      if (!t.imageUrl && t.iconAt === 0) queueIcon(t.mint)
    }
    for (const mint of due) {
      const t = tokens.get(mint)
      if (t && !seen.has(mint)) t.metaAt = now
    }
    await classifyDue()
  } finally {
    metaBusy = false
  }
}

let classifying = false
let mintDir: Map<string, MintKind> | null = null
let dirLoading = false

/** Mint-address directory (stables + blue chips) from CoinGecko; reloaded daily. */
async function directoryTick(): Promise<void> {
  if (dirLoading) return
  dirLoading = true
  try {
    const before = mintDir?.size ?? 0
    const next = await loadDirectory()
    if (next.size > 0) {
      mintDir = next
      if (next.size !== before) {
        for (const t of tokens.values()) t.catAt = 0
      }
    }
  } catch {
    /* directory unavailable — coin-id classification still applies */
  } finally {
    dirLoading = false
  }
}

async function classifyDue(): Promise<void> {
  if (classifying) return
  classifying = true
  try {
    const now = Date.now()
    const due = [...tokens.values()].filter(
      (t) => t.metaAt > 0 && (t.catAt === 0 || now - t.catAt > 24 * 60 * 60_000),
    )
    if (due.length === 0) return
    const idx = await rwaIndex().catch(() => null)
    for (const t of due) {
      const rwa = idx ? matchRwa(idx, t.name || t.symbol, t.symbol) : null
      const byMint = mintDir?.get(t.mint)
      let cat: TokenCategory
      if (byMint === 'stable') cat = 'stable'
      else if (rwa) cat = 'rwa'
      else if (byMint) cat = byMint
      else {
        let cats: string[] = []
        if (t.coinId) {
          const map = await coinCategories([t.coinId]).catch(() => new Map<string, string[]>())
          cats = map.get(t.coinId) ?? []
        }
        cat = classifyToken(t.coinId, cats, false)
      }
      t.catAt = now
      if (cat === 'stable') {
        removeToken(t)
        continue
      }
      if (cat !== t.category) t.category = cat
    }
  } finally {
    classifying = false
  }
}

function expireTick(): void {
  const now = Date.now()
  for (const t of [...tokens.values()]) {
    if (now - t.lastSeenAt > 30 * 60_000) removeToken(t)
  }
  for (const [addr, p] of [...pools]) {
    if (now - p.seenAt > 60 * 60_000) pools.delete(addr)
  }
}

export function startUniverse(): void {
  void refreshTick()
  void discoveryTick()
  void directoryTick()
  setInterval(discoveryTick, 60_000)
  setInterval(refreshTick, 15_000)
  setInterval(metaTick, 5_000)
  setInterval(iconTick, 100)
  setInterval(enumerationTick, 60)
  setInterval(expireTick, 30_000)
  setInterval(directoryTick, 60_000)
  setInterval(publishNow, 5_000)
}

/* ── detail view (built from the same records, no API calls) ─────────────── */

export type ClipRequest = { clip: number; unit: 'SOL' | 'USD'; maxImpactPct: number }

export type DetailPool = {
  address: string
  dex: string
  name: string
  reserveUsd: number | null
  quoteReserveUsd: number | null
  priceUsd: number | null
  volume24Usd: number
  share: number
}

export function tokenDetail(
  mint: string,
  req: ClipRequest,
): {
  token: Record<string, unknown>
  exits: ExitStep[]
} | null {
  const t = tokens.get(mint)
  if (!t) return null
  const sol = req.unit === 'SOL' ? solUsdNow : null
  const clipUsd = req.unit === 'SOL' ? (sol === null ? NaN : req.clip * sol) : req.clip
  const quoteReserveUsd = t.quoteReserveUsd

  const rows: DetailPool[] = []
  let total = 0
  for (const addr of t.poolAddrs) {
    const p = pools.get(addr)
    if (!p || p.reserveUsd === null || p.reserveUsd < MIN_POOL_RESERVE_USD) continue
    const side = quoteSideUsd(p.reserveUsd)
    total += side ?? 0
    rows.push({
      address: p.address,
      dex: p.dex,
      name: p.name,
      reserveUsd: p.reserveUsd,
      quoteReserveUsd: side,
      priceUsd: p.priceUsd,
      volume24Usd: p.volume24Usd,
      share: 0,
    })
  }
  for (const row of rows) row.share = total > 0 && row.quoteReserveUsd !== null ? row.quoteReserveUsd / total : 0
  rows.sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0))

  const impact = quoteReserveUsd === null || !Number.isFinite(clipUsd) ? null : entryImpactPct(clipUsd, quoteReserveUsd)
  const capacityUsd = quoteReserveUsd === null ? null : quoteReserveUsd * (req.maxImpactPct / 100)
  const capacityClip = capacityUsd === null ? null : sol ? capacityUsd / sol : capacityUsd

  const deepest = rows[0]
  const price = t.priceUsd ?? rows.find((p) => p.priceUsd)?.priceUsd ?? null
  const exits: ExitStep[] = []
  if (quoteReserveUsd !== null && price !== null && price > 0 && Number.isFinite(clipUsd)) {
    for (const multiple of EXIT_MULTIPLES) {
      const step = exitProjection({ quoteReserveUsd, tokenPriceUsd: price }, clipUsd, multiple)
      if (step) exits.push(step)
    }
  }

  return {
    token: {
      mint: t.mint,
      symbol: t.symbol,
      name: t.name,
      category: t.category,
      imageUrl: t.imageUrl,
      priceUsd: t.priceUsd,
      change24h: t.change24h,
      change5m: t.change5m,
      change1h: t.change1h,
      change6h: t.change6h,
      txns24: t.txns24,
      fdvUsd: t.metaFdv ?? t.rowFdv,
      marketCapUsd: t.marketCapUsd,
      volume24Usd: t.volume24Usd,
      ageHours: t.createdAt ? (Date.now() - t.createdAt) / 3_600_000 : null,
      poolCount: t.poolCount,
      measured: quoteReserveUsd !== null,
      ignoredPools: 0,
      quoteReserveUsd,
      capacityUsd,
      capacityClip,
      entryImpactPct: impact,
      fits: impact !== null && impact <= req.maxImpactPct,
      bestPool: deepest
        ? { address: deepest.address, dex: deepest.dex, reserveUsd: deepest.reserveUsd, share: deepest.share }
        : null,
      pools: rows,
    },
    exits,
  }
}
