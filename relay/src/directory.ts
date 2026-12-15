/**
 * Mint → asset-class directory.
 *
 * CoinGecko's onchain token info only sometimes carries a `coingecko_coin_id`,
 * so classifying by coin id alone misses blue chips (JUP, RAY, KMNO, JLP, STRK,
 * WSOL…) and stables that come without an id. This builds an explicit mint list
 * from CoinGecko instead:
 *
 *   • the whole `stablecoins` category → every stable's Solana mint
 *   • the top 500 coins by market cap → their Solana mints, unless CoinGecko
 *     files them as a Meme (BONK, WIF… stay memes)
 *
 * Cached to disk for a day so restarts don't rebuild it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cg } from './coingecko.js'
import { classifyToken, mapLimit } from './market.js'

export type MintKind = 'stable' | 'major'

const FILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'mint-directory.json')
const TTL = 24 * 60 * 60_000
const DETAIL =
  '?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false&sparkline=false'

type Dump = { at: number; mints: Record<string, MintKind> }

/** Curated overrides: mints CoinGecko's coin dataset doesn't carry. */
const EXTRA_MINTS: Record<string, MintKind> = {
  // Wrapped Monero (wxmr.io) — Jupiter-verified, 53k holders, ~3.6k XMR supply
  WXMRyRZhsa19ety5erZhHg4N3xj3EVN92u94422teJp: 'major',
}

/**
 * Address-level blocklist: copy tokens with fake liquidity — the pool's token
 * side is priced into the billions while its SOL vault holds only a few SOL
 * (e.g. the 3 fake "MONERO" mints: 6.5M tokens vs 3.6 SOL in the CLMM vault).
 */
export const BLOCKED_MINTS = new Set<string>([
  'FsxctzyfiFoHLjGkmew1is5grrBexeY5NHMnSFbL78UV',
  '5rMsN4ndKBjfpid5cd3K5UMZWPNFq8wYras5bKua51Yk',
  'HQ68QokPC1jNqBW8JGoSnkTYQw29NLBFnTSyXFjwtQW5',
])

function mapWithExtras(record: Record<string, MintKind>): Map<string, MintKind> {
  const out = new Map(Object.entries(record))
  for (const [mint, kind] of Object.entries(EXTRA_MINTS)) out.set(mint, kind)
  return out
}

let mem: Dump | null = null
let building: Promise<Dump> | null = null

const fresh = (d: Dump | null): d is Dump => !!d && Date.now() - d.at < TTL

export function currentDirectory(): Map<string, MintKind> | null {
  return mem ? new Map(Object.entries(mem.mints)) : null
}

async function build(): Promise<Dump> {
  const mints: Record<string, MintKind> = {}
  // anchors that must never be wrong
  mints['So11111111111111111111111111111111111111112'] = 'major' // WSOL

  const ids = new Set<string>()
  const addPage = async (url: string): Promise<number> => {
    try {
      const rows = await cg<Array<{ id?: string }>>(url, 60_000)
      if (!Array.isArray(rows)) return 0
      for (const r of rows) if (r?.id) ids.add(r.id)
      return rows.length
    } catch {
      return 0
    }
  }

  // every stablecoin CoinGecko lists
  for (let page = 1; page <= 4; page += 1) {
    const n = await addPage(
      `/coins/markets?vs_currency=usd&category=stablecoins&per_page=250&page=${page}&sparkline=false`,
    )
    if (n < 250) break
  }
  // top 500 by market cap (blue chips + ecosystem coins)
  for (let page = 1; page <= 2; page += 1) {
    const n = await addPage(
      `/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${page}&sparkline=false`,
    )
    if (n < 250) break
  }

  const list = [...ids]
  await mapLimit(list, 8, async (id) => {
    try {
      const d = await cg<{ platforms?: Record<string, string | null>; categories?: string[] }>(
        `/coins/${encodeURIComponent(id)}${DETAIL}`,
        TTL,
      )
      const mint = d?.platforms?.solana
      if (typeof mint !== 'string' || !mint) return
      const cats = (d.categories ?? []).map((c) => c.toLowerCase())
      const kind = classifyToken(id, cats, false)
      if (kind === 'stable' || kind === 'major') mints[mint] = kind
    } catch {
      /* one coin missed — the rest still map */
    }
  })

  return { at: Date.now(), mints }
}

/** Load the directory (disk → memory), rebuilding it when older than a day. */
export async function loadDirectory(): Promise<Map<string, MintKind>> {
  if (fresh(mem)) return mapWithExtras(mem.mints)
  if (!mem) {
    try {
      if (existsSync(FILE)) {
        const d = JSON.parse(readFileSync(FILE, 'utf8')) as Dump
        if (d && d.mints) mem = d
      }
    } catch {
      /* corrupt cache — rebuild */
    }
  }
  if (fresh(mem)) return mapWithExtras(mem.mints)
  if (!building) {
    building = build()
      .then((d) => {
        mem = d
        try {
          mkdirSync(dirname(FILE), { recursive: true })
          writeFileSync(FILE, JSON.stringify(d))
        } catch {
          /* disk write is best-effort */
        }
        return d
      })
      .finally(() => {
        building = null
      })
  }
  try {
    const d = await building
    return mapWithExtras(d.mints)
  } catch {
    const fallback = mem as Dump | null
    return fallback ? new Map(Object.entries(fallback.mints)) : new Map()
  }
}
