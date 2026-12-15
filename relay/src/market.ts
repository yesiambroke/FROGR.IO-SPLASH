/**
 * Market data: megafilter → tokens → pools → clip numbers.
 *
 * Everything is CoinGecko. No RPC, no indexer of our own.
 */
import { cg, type MegafilterRow } from './coingecko.js'
import { entryImpactPct, exitProjection, quoteSideUsd, EXIT_MULTIPLES, type ExitStep } from './impact.js'

const MAJOR = new Set([
  'SOL',
  'WSOL',
  'USDC',
  'USDT',
  'USDG',
  'PYUSD',
  'WBTC',
  'CBBTC',
  'ETH',
  'WETH',
  'DAI',
  'USDS',
  'FDUSD',
])

/* ── classification: by CoinGecko coin id → categories, never by ticker ──────── */

/** CoinGecko category labels that mark a stablecoin. */
const STABLE_CATS = new Set(['stablecoins', 'usd stablecoin', 'eur stablecoin', 'stablecoin', 'yield-bearing stablecoins'])
/** Non-meme asset classes (blue chips, wrapped, LSTs). */
const MAJOR_CATS = new Set([
  'layer 1',
  'layer 2',
  'layer 3',
  'bridged-tokens',
  'wormhole assets',
  'liquid staking tokens',
  'liquid staked sol',
  'liquid staking',
  'liquid restaking',
  'restaking',
  'wrapped tokens',
  'crypto-backed tokens',
])
/** Protocol / sector labels: a real DeFi token, not a meme coin. */
const SECTOR_CATS = new Set([
  'decentralized finance (defi)',
  'decentralized exchange (dex)',
  'exchange-based tokens',
  'automated market maker (amm)',
  'dex aggregator',
  'lending/borrowing protocols',
  'perpetuals',
  'yield farming',
  'staking',
  'oracle',
  'infrastructure',
  'smart contract platform',
  'lp tokens',
  'launchpad',
  'gaming',
])
/** Yield-bearing dollars that CoinGecko files elsewhere. PRIME (hastra-prime) rides ~$1.07. */
const STABLE_BY_ID = new Set(['hastra-prime'])

export type TokenCategory = 'meme' | 'rwa' | 'major' | 'stable'

export function classifyToken(coinId: string | null, cats: string[], rwa: boolean): TokenCategory {
  if (coinId && STABLE_BY_ID.has(coinId)) return 'stable'
  if (cats.some((c) => STABLE_CATS.has(c))) return 'stable'
  if (rwa) return 'rwa'
  if (cats.some((c) => c.includes('real world assets') || c.includes('tokenized assets'))) return 'rwa'
  // CoinGecko's own Meme tag wins over any other side label (spx6900, BONK…)
  if (cats.some((c) => c === 'meme' || c === 'solana meme')) return 'meme'
  if (cats.some((c) => MAJOR_CATS.has(c) || SECTOR_CATS.has(c))) return 'major'
  return 'meme'
}

/* ── RWA index: CoinGecko's tokenized-asset market list, matched by name/symbol ── */

export type RwaMatch = { id: string; name: string; symbol: string; assetType: string }
export type RwaIndex = { at: number; byName: Map<string, RwaMatch>; bySymbol: Map<string, RwaMatch> }

let rwaCache: RwaIndex | null = null
let rwaLoading: Promise<RwaIndex> | null = null
const RWA_TTL = 6 * 60 * 60_000

type RwaRow = { id?: string; symbol?: string; name?: string; asset_type?: string }

/** All RWA markets (stocks, ETFs, commodities), cached for six hours. */
export async function rwaIndex(): Promise<RwaIndex> {
  if (rwaCache && Date.now() - rwaCache.at < RWA_TTL) return rwaCache
  if (rwaLoading) return rwaLoading
  rwaLoading = (async () => {
    const byName = new Map<string, RwaMatch>()
    const bySymbol = new Map<string, RwaMatch>()
    for (let page = 1; page <= 6; page += 1) {
      let rows: RwaRow[]
      try {
        rows = await cg<RwaRow[]>(`/rwas/markets?per_page=250&page=${page}`, RWA_TTL)
      } catch {
        break
      }
      if (!Array.isArray(rows) || rows.length === 0) break
      for (const row of rows) {
        if (!row.id) continue
        const name = String(row.name ?? '').trim()
        const symbol = String(row.symbol ?? '').trim().toUpperCase()
        const match: RwaMatch = {
          id: String(row.id),
          name,
          symbol,
          assetType: String(row.asset_type ?? ''),
        }
        if (name) byName.set(name.toLowerCase(), match)
        if (symbol) bySymbol.set(symbol, match)
      }
      if (rows.length < 250) break
    }
    rwaCache = { at: Date.now(), byName, bySymbol }
    return rwaCache
  })()
  try {
    return await rwaLoading
  } finally {
    rwaLoading = null
  }
}

/**
 * A token is an RWA when its name ("Anthropic - Backpack Securities") starts with a
 * known RWA market name, or its ticker matches one and the name still carries it.
 */
export function matchRwa(index: RwaIndex, name: string, symbol: string): RwaMatch | null {
  const lower = name.trim().toLowerCase()
  const base = lower.split(/\s+[-–—]\s+/)[0]?.trim() ?? lower
  // only a suffixed name ("Anthropic - Backpack Securities") counts as the stock —
  // a bare "Anthropic" memecoin copy is not an RWA
  if (base !== lower) {
    const byName = index.byName.get(lower) ?? index.byName.get(base)
    if (byName) return byName
  }
  const bySym = index.bySymbol.get(symbol.trim().toUpperCase())
  if (bySym && bySym.name && lower.includes(bySym.name.toLowerCase())) return bySym
  return null
}

const cleanId = (id?: string): string => (id ?? '').replace(/^solana_/, '')

const symbolParts = (name: string): [string, string] => {
  const [a = '', b = ''] = name.split(/\s*\/\s*/)
  return [a.trim(), b.trim()]
}

const num = (value: string | number | null | undefined): number | null => {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** Price changes can be negative — same parse, no sign check. */
const snum = (value: string | number | null | undefined): number | null => {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

export type ParsedPool = {
  address: string
  name: string
  dex: string
  baseMint: string
  quoteMint: string
  baseSymbol: string
  quoteSymbol: string
  reserveUsd: number | null
  basePriceUsd: number | null
  quotePriceUsd: number | null
  volume24Usd: number
  uniqueTraders24: number
  createdAt: number | null
}

export function parsePool(row: MegafilterRow): ParsedPool | null {
  const address = row.attributes?.address
  if (!address) return null
  const [baseSymbol, quoteSymbol] = symbolParts(String(row.attributes.name ?? ''))
  return {
    address,
    name: String(row.attributes.name ?? ''),
    dex: cleanId(row.relationships?.dex?.data?.id),
    baseMint: cleanId(row.relationships?.base_token?.data?.id),
    quoteMint: cleanId(row.relationships?.quote_token?.data?.id),
    baseSymbol,
    quoteSymbol,
    reserveUsd: num(row.attributes.reserve_in_usd),
    basePriceUsd: num(row.attributes.base_token_price_usd),
    quotePriceUsd: num(row.attributes.quote_token_price_usd),
    volume24Usd: num(row.attributes.volume_usd?.h24) ?? 0,
    uniqueTraders24: row.attributes.transactions?.h24?.unique_traders ?? 0,
    createdAt: row.attributes.pool_created_at ? Date.parse(row.attributes.pool_created_at) || null : null,
  }
}

export type MemeSide = { mint: string; symbol: string; priceUsd: number | null }

/**
 * Which side of the pool is the memecoin. A pool of two majors (SOL/USDC) is
 * not a meme pool and returns null.
 */
export function memeSide(pool: ParsedPool): MemeSide | null {
  const baseIsMajor = MAJOR.has(pool.baseSymbol.toUpperCase())
  const quoteIsMajor = MAJOR.has(pool.quoteSymbol.toUpperCase())
  if (baseIsMajor && quoteIsMajor) return null

  const tokenIsBase = !baseIsMajor || quoteIsMajor
  const mint = tokenIsBase ? pool.baseMint : pool.quoteMint
  const symbol = tokenIsBase ? pool.baseSymbol : pool.quoteSymbol
  if (!mint) return null
  return { mint, symbol, priceUsd: tokenIsBase ? pool.basePriceUsd : pool.quotePriceUsd }
}

/** Price of the memecoin in a pool, whichever side it sits on. */
function tokenPriceOf(pool: ParsedPool, mint: string): number | null {
  if (pool.baseMint === mint) return pool.basePriceUsd
  if (pool.quoteMint === mint) return pool.quotePriceUsd
  return null
}

export async function megafilter(page: number): Promise<MegafilterRow[]> {
  const body = await cg<{ data: MegafilterRow[] }>(
    `/onchain/pools/megafilter?networks=solana&page=${page}&sort=h24_volume_usd_desc`,
    20_000,
  )
  return body.data ?? []
}

export async function tokenPools(mint: string): Promise<ParsedPool[]> {
  const body = await cg<{ data: MegafilterRow[] }>(
    `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/pools?page=1`,
    120_000,
  )
  return (body.data ?? []).map(parsePool).filter((p): p is ParsedPool => p !== null)
}

export async function solUsd(): Promise<number | null> {
  const body = await cg<{ solana?: { usd?: number } }>('/simple/price?ids=solana&vs_currencies=usd', 30_000)
  const price = body.solana?.usd
  return Number.isFinite(price) ? (price as number) : null
}

export type TokenInfo = {
  name: string
  symbol: string
  imageUrl: string | null
  marketCapUsd: number | null
  fdvUsd: number | null
  coinId: string | null
}

/** CoinGecko coin id → its category labels, cached a day per coin. */
const catCache = new Map<string, { at: number; cats: string[] }>()
const CATS_TTL = 24 * 60 * 60_000

export async function coinCategories(ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  const missing = [...new Set(ids.filter(Boolean))].filter((id) => {
    const hit = catCache.get(id)
    return !hit || Date.now() - hit.at > CATS_TTL
  })
  await mapLimit(missing, 8, async (id) => {
    try {
      const body = await cg<{ categories?: string[] }>(
        `/coins/${encodeURIComponent(id)}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false&sparkline=false`,
        60_000,
      )
      catCache.set(id, { at: Date.now(), cats: (body.categories ?? []).map((c) => c.toLowerCase()) })
    } catch {
      catCache.set(id, { at: Date.now(), cats: [] })
    }
  })
  for (const id of ids) {
    const hit = catCache.get(id)
    if (hit) out.set(id, hit.cats)
  }
  return out
}

/** Names, logos and market cap for many tokens in a few batch calls (cached 30 min). */
export async function tokenInfos(mints: string[]): Promise<Map<string, TokenInfo>> {
  const out = new Map<string, TokenInfo>()
  const unique = [...new Set(mints)].slice(0, 240)
  for (let i = 0; i < unique.length; i += 30) {
    const chunk = unique.slice(i, i + 30)
    try {
      const body = await cg<{ data: Array<{ attributes: Record<string, unknown> }> }>(
        `/onchain/networks/solana/tokens/multi/${chunk.join(',')}`,
        30 * 60_000,
      )
      for (const row of body.data ?? []) {
        const a = row.attributes ?? {}
        const address = String(a.address ?? '')
        if (!address) continue
        out.set(address, {
          name: String(a.name ?? ''),
          symbol: String(a.symbol ?? ''),
          imageUrl: typeof a.image_url === 'string' && /^https?:\/\//.test(a.image_url) ? a.image_url : null,
          marketCapUsd: num(a.market_cap_usd as string | null),
          fdvUsd: num(a.fdv_usd as string | null),
          coinId: typeof a.coingecko_coin_id === 'string' && a.coingecko_coin_id ? a.coingecko_coin_id : null,
        })
      }
    } catch {
      /* a batch miss only costs logos, never numbers */
    }
  }
  return out
}

export type Clip = { clipUsd: number; tolerancePct: number; solUsd: number | null }

/**
 * A pool needs at least this much reported reserve to count as depth. Below it the
 * reserve is dust or an indexer artefact — pumpswap pools report $0.0016 against
 * $31M of volume — and a capacity built from it is fiction.
 */
export const MIN_POOL_RESERVE_USD = 1_000

export type TokenNumbers = {
  mint: string
  symbol: string
  name: string
  category: TokenCategory
  imageUrl: string | null
  priceUsd: number | null
  change24h: number | null
  change5m: number | null
  change1h: number | null
  change6h: number | null
  txns24: number
  fdvUsd: number | null
  marketCapUsd: number | null
  volume24Usd: number
  ageHours: number | null
  poolCount: number
  measured: boolean
  ignoredPools: number
  quoteReserveUsd: number | null
  capacityUsd: number | null
  capacityClip: number | null
  entryImpactPct: number | null
  fits: boolean
  bestPool: { address: string; dex: string; reserveUsd: number | null; share: number } | null
  pools: Array<{
    address: string
    dex: string
    name: string
    reserveUsd: number | null
    quoteReserveUsd: number | null
    priceUsd: number | null
    volume24Usd: number
    share: number
  }>
}

/** Everything the board needs for one token, at the user's clip. */
export async function screenToken(
  mint: string,
  meta: {
    symbol: string
    name?: string
    imageUrl?: string | null
    coinId?: string | null
    priceUsd: number | null
    change24h?: number | null
    change5m?: number | null
    change1h?: number | null
    change6h?: number | null
    txns24?: number
    fdvUsd: number | null
    marketCapUsd?: number | null
    volume24Usd: number
    ageHours: number | null
  },
  clip: Clip,
): Promise<TokenNumbers> {
  const pools = await tokenPools(mint).catch(() => [])
  const usable = pools.filter((pool) => pool.reserveUsd !== null && pool.reserveUsd >= MIN_POOL_RESERVE_USD)

  let quoteTotal = 0
  const rows = usable.map((pool) => {
    const reserve = pool.reserveUsd
    const side = reserve === null ? null : quoteSideUsd(reserve)
    if (side !== null) quoteTotal += side
    return {
      address: pool.address,
      dex: pool.dex,
      name: pool.name,
      reserveUsd: reserve,
      quoteReserveUsd: side,
      priceUsd: tokenPriceOf(pool, mint),
      volume24Usd: pool.volume24Usd,
      share: 0,
    }
  })

  for (const row of rows) {
    row.share = quoteTotal > 0 && row.quoteReserveUsd !== null ? row.quoteReserveUsd / quoteTotal : 0
  }

  const quoteReserveUsd = quoteTotal > 0 ? quoteTotal : null
  const impact = quoteReserveUsd === null ? null : entryImpactPct(clip.clipUsd, quoteReserveUsd)
  const capacityUsd = quoteReserveUsd === null ? null : quoteReserveUsd * (clip.tolerancePct / 100)
  const capacityClip =
    capacityUsd === null ? null : clip.solUsd ? capacityUsd / clip.solUsd : capacityUsd

  const deepest = rows.reduce<(typeof rows)[number] | null>(
    (best, row) => (!best || (row.reserveUsd ?? 0) > (best.reserveUsd ?? 0) ? row : best),
    null,
  )

  const displayName = meta.name || meta.symbol
  const rwa = matchRwa(await rwaIndex(), displayName, meta.symbol)
  const cats = meta.coinId ? ((await coinCategories([meta.coinId])).get(meta.coinId) ?? []) : []
  const category = classifyToken(meta.coinId ?? null, cats, rwa !== null)

  return {
    mint,
    symbol: meta.symbol,
    name: displayName,
    category,
    imageUrl: meta.imageUrl ?? null,
    priceUsd: meta.priceUsd,
    change24h: meta.change24h ?? null,
    change5m: meta.change5m ?? null,
    change1h: meta.change1h ?? null,
    change6h: meta.change6h ?? null,
    txns24: meta.txns24 ?? 0,
    fdvUsd: meta.fdvUsd,
    marketCapUsd: meta.marketCapUsd ?? meta.fdvUsd,
    volume24Usd: meta.volume24Usd,
    ageHours: meta.ageHours,
    poolCount: rows.length,
    measured: quoteTotal > 0,
    ignoredPools: pools.length - usable.length,
    quoteReserveUsd,
    capacityUsd,
    capacityClip,
    entryImpactPct: impact,
    fits: impact !== null && impact <= clip.tolerancePct,
    bestPool: deepest
      ? { address: deepest.address, dex: deepest.dex, reserveUsd: deepest.reserveUsd, share: deepest.share }
      : null,
    pools: rows.sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0)),
  }
}

export type ScreenRequest = { clip: number; unit: 'SOL' | 'USD'; maxImpactPct: number }

export type ScreenResult = {
  at: number
  solUsd: number | null
  clipUsd: number
  maxImpactPct: number
  scanned: number
  fitting: number
  counts: { meme: number; rwa: number; major: number }
  tokens: TokenNumbers[]
}

/**
 * Discovery slices — every query uses the documented megafilter parameters
 * (docs.coingecko.com/reference/pools-megafilter): sort, h24_volume_usd_min,
 * tx_count_min + tx_count_duration, price_change_percentage_min + duration,
 * pool_created_hour_max. 20 pools per page.
 */
type DiscoverySlice = { name: string; query: string; pages: number }

const DISCOVERY_SLICES: DiscoverySlice[] = [
  { name: 'volume', query: 'sort=h24_volume_usd_desc&h24_volume_usd_min=100000', pages: 15 },
  { name: 'active', query: 'sort=h24_tx_count_desc&tx_count_min=500&tx_count_duration=24h', pages: 8 },
  {
    name: 'movers',
    query: 'sort=h24_volume_usd_desc&price_change_percentage_min=40&price_change_percentage_duration=1h',
    pages: 6,
  },
  { name: 'fresh', query: 'sort=pool_created_at_desc&pool_created_hour_max=24', pages: 8 },
  { name: 'lowcap', query: 'sort=h24_volume_usd_desc&fdv_usd_max=250000', pages: 6 },
]

export async function megafilterSlice(query: string, page: number): Promise<MegafilterRow[]> {
  const body = await cg<{ data: MegafilterRow[] }>(
    `/onchain/pools/megafilter?networks=solana&page=${page}&${query}`,
    20_000,
  )
  return body.data ?? []
}

/** One discovery sweep: every slice, all pages, in parallel. */
export async function discoverRows(): Promise<MegafilterRow[]> {
  const out: MegafilterRow[] = []
  await Promise.all(
    DISCOVERY_SLICES.map(async (slice) => {
      for (let page = 1; page <= slice.pages; page += 1) {
        try {
          const rows = await megafilterSlice(slice.query, page)
          for (const row of rows) out.push(row)
        } catch {
          break
        }
      }
    }),
  )
  return out
}

/** Screen results per (clip, unit, tolerance) — the pool scans are the expensive part. */
const screenCache = new Map<string, { at: number; value: ScreenResult }>()
const SCREEN_TTL = 45_000

export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      out[index] = await fn(items[index]!)
    }
  })
  await Promise.all(workers)
  return out
}

export async function screen(req: ScreenRequest): Promise<ScreenResult> {
  const cacheKey = `${req.clip}|${req.unit}|${req.maxImpactPct}`
  const cached = screenCache.get(cacheKey)
  if (cached && Date.now() - cached.at < SCREEN_TTL) return cached.value

  const sol = req.unit === 'SOL' ? await solUsd() : null
  const clipUsd = req.unit === 'SOL' ? (sol === null ? Number.NaN : req.clip * sol) : req.clip
  if (!Number.isFinite(clipUsd) || clipUsd <= 0) throw new Error('could not price SOL/USD right now')
  const clip: Clip = { clipUsd, tolerancePct: req.maxImpactPct, solUsd: sol }

  // discovery: union of official megafilter slices → unique tokens, best (highest 24h volume) pool row per token
  const found = new Map<
    string,
    {
      symbol: string
      priceUsd: number | null
      fdvUsd: number | null
      marketCapUsd: number | null
      change24h: number | null
      change5m: number | null
      change1h: number | null
      change6h: number | null
      txns24: number
      volume24Usd: number
      age: number | null
    }
  >()

  const absorb = (rows: MegafilterRow[]): void => {
    for (const raw of rows) {
      const pool = parsePool(raw)
      if (!pool || pool.reserveUsd === null) continue
      const side = memeSide(pool)
      if (!side) continue
      const age = pool.createdAt ? (Date.now() - pool.createdAt) / 3_600_000 : null
      const prev = found.get(side.mint)
      if (!prev || pool.volume24Usd > prev.volume24Usd) {
        const pc = raw.attributes.price_change_percentage
        const tx = raw.attributes.transactions?.h24
        found.set(side.mint, {
          symbol: side.symbol,
          priceUsd: side.priceUsd,
          fdvUsd: num(raw.attributes.fdv_usd),
          marketCapUsd: num(raw.attributes.market_cap_usd),
          change24h: snum(pc?.h24),
          change5m: snum(pc?.m5),
          change1h: snum(pc?.h1),
          change6h: snum(pc?.h6),
          txns24: (tx?.buys ?? 0) + (tx?.sells ?? 0),
          volume24Usd: pool.volume24Usd,
          age,
        })
      }
    }
  }

  await Promise.all(
    DISCOVERY_SLICES.map(async (slice) => {
      for (let page = 1; page <= slice.pages; page += 1) {
        try {
          absorb(await megafilterSlice(slice.query, page))
        } catch {
          break
        }
      }
    }),
  )

  const entries = [...found.entries()].sort((a, b) => b[1].volume24Usd - a[1].volume24Usd).slice(0, 200)
  const info = await tokenInfos(entries.map(([mint]) => mint))

  const tokens = (
    await mapLimit(entries, 8, async ([mint, meta]) => {
      try {
        const extra = info.get(mint)
        return await screenToken(
          mint,
          {
            symbol: extra?.symbol || meta.symbol,
            name: extra?.name || meta.symbol,
            imageUrl: extra?.imageUrl ?? null,
            coinId: extra?.coinId ?? null,
            priceUsd: meta.priceUsd,
            change24h: meta.change24h,
            change5m: meta.change5m,
            change1h: meta.change1h,
            change6h: meta.change6h,
            txns24: meta.txns24,
            fdvUsd: extra?.fdvUsd ?? meta.fdvUsd,
            marketCapUsd: extra?.marketCapUsd ?? meta.marketCapUsd,
            volume24Usd: meta.volume24Usd,
            ageHours: meta.age,
          },
          clip,
        )
      } catch {
        return null
      }
    })
  )
    .filter((token): token is TokenNumbers => token !== null)
    .filter((token) => token.category !== 'stable')

  tokens.sort((a, b) => b.volume24Usd - a.volume24Usd)

  const result: ScreenResult = {
    at: Date.now(),
    solUsd: sol,
    clipUsd,
    maxImpactPct: req.maxImpactPct,
    scanned: entries.length,
    fitting: tokens.filter((t) => t.fits).length,
    counts: {
      meme: tokens.filter((t) => t.category === 'meme').length,
      rwa: tokens.filter((t) => t.category === 'rwa').length,
      major: tokens.filter((t) => t.category === 'major').length,
    },
    tokens,
  }
  screenCache.set(cacheKey, { at: Date.now(), value: result })
  if (screenCache.size > 24) {
    const oldest = [...screenCache.entries()].sort((a, b) => a[1].at - b[1].at)[0]
    if (oldest) screenCache.delete(oldest[0])
  }
  return result
}

export type TokenDetail = {
  token: TokenNumbers
  exits: ExitStep[]
}

export async function tokenDetail(req: ScreenRequest & { mint: string }): Promise<TokenDetail> {
  const sol = req.unit === 'SOL' ? await solUsd() : null
  const clipUsd = req.unit === 'SOL' ? (sol === null ? Number.NaN : req.clip * sol) : req.clip
  if (!Number.isFinite(clipUsd) || clipUsd <= 0) throw new Error('could not price SOL/USD right now')

  const raw = await megafilter(1)
  const hit = raw.map(parsePool).find((p) => p && (p.baseMint === req.mint || p.quoteMint === req.mint))

  const side = hit ? memeSide(hit) : null
  const priceUsd = hit ? tokenPriceOf(hit, req.mint) : null
  const extra = (await tokenInfos([req.mint])).get(req.mint)
  const meta = {
    symbol: extra?.symbol || side?.symbol || req.mint.slice(0, 4),
    name: extra?.name || side?.symbol || req.mint.slice(0, 4),
    imageUrl: extra?.imageUrl ?? null,
    coinId: extra?.coinId ?? null,
    priceUsd,
    fdvUsd: extra?.fdvUsd ?? num(hit ? raw.find((r) => r.attributes?.address === hit.address)?.attributes.fdv_usd : null),
    marketCapUsd: extra?.marketCapUsd ?? null,
    volume24Usd: hit?.volume24Usd ?? 0,
    ageHours: hit?.createdAt ? (Date.now() - hit.createdAt) / 3_600_000 : null,
  }

  const token = await screenToken(req.mint, meta, {
    clipUsd,
    tolerancePct: req.maxImpactPct,
    solUsd: sol,
  })

  const price = token.priceUsd ?? token.pools.find((p) => p.priceUsd)?.priceUsd ?? null
  const exits: ExitStep[] = []
  if (token.quoteReserveUsd !== null && price !== null && price > 0) {
    for (const multiple of EXIT_MULTIPLES) {
      const step = exitProjection({ quoteReserveUsd: token.quoteReserveUsd, tokenPriceUsd: price }, clipUsd, multiple)
      if (step) exits.push(step)
    }
  }

  return { token, exits }
}
