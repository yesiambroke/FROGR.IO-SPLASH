/**
 * CoinGecko Pro client — the single data source this project talks to.
 *
 * The key lives in relay/.env and is read lazily so the server can start
 * without one (health reports "missing" instead of crashing).
 */
const BASE = 'https://pro-api.coingecko.com/api/v3'
const TIMEOUT_MS = 12_000

const apiKey = (): string => process.env.COINGECKO_API_KEY ?? ''

export const cgConfigured = (): boolean => apiKey().length > 0

type CacheEntry = { at: number; value: unknown }
const cache = new Map<string, CacheEntry>()

/**
 * Client-side rate gate: CoinGecko counts every request toward the plan's
 * per-minute limit, so we pace dispatch below it (Analyst = 500/min) and retry
 * the odd 429 instead of quietly losing a token's pool scan.
 */
const LIMIT_PER_MIN = 440
const stamps: number[] = []
let gate: Promise<void> = Promise.resolve()

function nextSlot(): Promise<void> {
  gate = gate.then(async () => {
    for (;;) {
      const now = Date.now()
      while (stamps.length && now - stamps[0] > 60_000) stamps.shift()
      if (stamps.length < LIMIT_PER_MIN) {
        stamps.push(now)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 60_000 - (now - stamps[0]) + 50))
    }
  })
  return gate
}

/** GET a CoinGecko Pro path, cached in memory for `ttlMs`. */
export async function cg<T>(path: string, ttlMs = 30_000): Promise<T> {
  const key = apiKey()
  if (!key) throw new Error('COINGECKO_API_KEY is not set')

  const hit = cache.get(path)
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await nextSlot()
    const response = await fetch(BASE + path, {
      headers: { accept: 'application/json', 'x-cg-pro-api-key': key },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, 1200 * (attempt + 1)))
      continue
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`CoinGecko ${response.status}${text ? `: ${text.slice(0, 160)}` : ''}`)
    }

    const value = (await response.json()) as T
    cache.set(path, { at: Date.now(), value })
    return value
  }
  throw new Error('CoinGecko 429: rate limited after retries')
}

export type RowRef = { data?: { id?: string } }

export type MegafilterRow = {
  id: string
  type: string
  attributes: {
    address: string
    name: string
    pool_created_at: string | null
    base_token_price_usd: string | null
    quote_token_price_usd: string | null
    reserve_in_usd: string | null
    fdv_usd: string | null
    market_cap_usd: string | null
    price_change_percentage: Record<string, number | null> | null
    transactions: Record<string, { buys?: number; sells?: number; buyers?: number; sellers?: number; unique_traders?: number } | null> | null
    volume_usd: Record<string, number | null> | null
  }
  relationships?: {
    base_token?: RowRef
    quote_token?: RowRef
    dex?: RowRef
  }
}

export type MegafilterResponse = { data: MegafilterRow[] }
