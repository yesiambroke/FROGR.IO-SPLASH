/**
 * Impact math for a clip against constant-product pools.
 *
 * Pool convention: a constant-product pool holds equal *value* on both sides, so
 * the USD value of the side you pay with (the quote side) is half of
 * reserve_in_usd. Everything here is USD-denominated, so the quote token (SOL,
 * USDC, WBTC…) does not matter.
 *
 * These are pre-fee, constant-product numbers. Concentrated pools (CLMM/DLMM)
 * keep out-of-range liquidity in `reserve_in_usd`, so their real depth is lower;
 * the UI must label that.
 */

const finite = (value: number): boolean => Number.isFinite(value) && value > 0

/** USD value of the side you pay with (= half of the reported total reserve). */
export function quoteSideUsd(reserveUsd: number): number | null {
  return finite(reserveUsd) ? reserveUsd / 2 : null
}

/** Clip size that lands exactly on the tolerance: impact ≈ clip / quote side. */
export function cleanCapacityUsd(reserveUsd: number, tolerancePct: number): number | null {
  const side = quoteSideUsd(reserveUsd)
  if (side === null || !Number.isFinite(tolerancePct) || tolerancePct <= 0) return null
  return side * (Math.min(tolerancePct, 100) / 100)
}

/** Total quote-side USD across a token's pools — capacity adds up across pools. */
export function totalQuoteReserveUsd(reservesUsd: number[]): number | null {
  let total = 0
  for (const reserve of reservesUsd) {
    const side = quoteSideUsd(reserve)
    if (side !== null) total += side
  }
  return total > 0 ? total : null
}

/** Entry impact in percent for a clip paid into a quote reserve (single pool or summed). */
export function entryImpactPct(clipUsd: number, quoteReserveUsd: number): number | null {
  if (!Number.isFinite(clipUsd) || clipUsd <= 0 || !finite(quoteReserveUsd)) return null
  return (clipUsd / quoteReserveUsd) * 100
}

export type ExitStep = {
  multiple: number
  /** your bag as a share of the token reserve after the run */
  bagTokens: number
  /** impact of selling the whole bag at that price, in percent */
  exitImpactPct: number
  /** USD received for the bag at that price */
  receivedUsd: number
  /** received / what you paid — 1.86 means you captured 86% of a 2× */
  realizedMultiple: number
}

/**
 * What your bag faces on the way out if the price reaches `multiple`× spot.
 *
 * Constant product with k fixed (no LP added/removed, no migration):
 * at price m·P the reserves become T' = T/√m and Q' = Q·√m, so the token side
 * shrinks while your bag stays the same size — that is why exit impact is
 * always worse than entry impact.
 */
export function exitProjection(
  pool: { quoteReserveUsd: number; tokenPriceUsd: number },
  clipUsd: number,
  multiple: number,
): ExitStep | null {
  const { quoteReserveUsd, tokenPriceUsd } = pool
  if (!finite(quoteReserveUsd) || !finite(tokenPriceUsd) || !finite(clipUsd) || !finite(multiple)) return null
  if (multiple < 1) return null

  const tokenReserve = quoteReserveUsd / tokenPriceUsd
  const bag = (tokenReserve * clipUsd) / (quoteReserveUsd + clipUsd)
  const root = Math.sqrt(multiple)
  const tokenAfter = tokenReserve / root
  const quoteAfter = quoteReserveUsd * root

  const receivedUsd = (quoteAfter * bag) / (tokenAfter + bag)
  if (!Number.isFinite(receivedUsd)) return null

  return {
    multiple,
    bagTokens: bag,
    exitImpactPct: (bag / (tokenAfter + bag)) * 100,
    receivedUsd,
    realizedMultiple: receivedUsd / clipUsd,
  }
}

/** Convenience: the multiples the exit view shows. */
export const EXIT_MULTIPLES = [2, 3, 5] as const
