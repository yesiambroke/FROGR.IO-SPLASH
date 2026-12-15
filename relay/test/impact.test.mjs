import test from 'node:test'
import assert from 'node:assert/strict'
import {
  quoteSideUsd,
  cleanCapacityUsd,
  totalQuoteReserveUsd,
  entryImpactPct,
  exitProjection,
  EXIT_MULTIPLES,
} from '../dist/impact.js'

test('quote side is half the reported reserve, and junk never becomes a number', () => {
  assert.equal(quoteSideUsd(200_000), 100_000)
  assert.equal(quoteSideUsd(0), null)
  assert.equal(quoteSideUsd(-5), null)
  assert.equal(quoteSideUsd(Number.NaN), null)
})

test('a clip of $3k into a $200k pool is 3% entry impact', () => {
  const side = quoteSideUsd(200_000)
  assert.equal(entryImpactPct(3_000, side), 3)
  assert.equal(cleanCapacityUsd(200_000, 3), 3_000)
  assert.equal(entryImpactPct(0, side), null)
  assert.equal(entryImpactPct(3_000, 0), null)
})

test('capacity adds across a token pools, so impact falls', () => {
  // two pools: $200k and $100k reserves -> 100k + 50k quote side
  const total = totalQuoteReserveUsd([200_000, 100_000])
  assert.equal(total, 150_000)
  assert.equal(entryImpactPct(3_000, total), 2)
  assert.ok(entryImpactPct(3_000, total) < entryImpactPct(3_000, quoteSideUsd(200_000)))
})

test('losing an entry: exit at 2x costs more than entry at the same size', () => {
  const pool = { quoteReserveUsd: 100_000, tokenPriceUsd: 1 }
  const entry = entryImpactPct(3_000, pool.quoteReserveUsd)
  assert.equal(entry, 3)

  const two = exitProjection(pool, 3_000, 2)
  assert.ok(two)
  // bag is fixed at 2912.6 tokens (2.91% of T), T shrinks to T/sqrt(2)
  assert.ok(Math.abs(two.bagTokens - 2_912.621) < 0.01)
  assert.ok(two.exitImpactPct > entry)
  assert.ok(Math.abs(two.exitImpactPct - 3.956) < 0.05)
  assert.ok(Math.abs(two.realizedMultiple - 1.865) < 0.02)
})

test('exit impact gets worse with every multiple, and you keep less of the run', () => {
  const pool = { quoteReserveUsd: 100_000, tokenPriceUsd: 1 }
  const steps = EXIT_MULTIPLES.map((m) => exitProjection(pool, 3_000, m))
  assert.deepEqual(steps.map((s) => s?.multiple), [2, 3, 5])

  for (let i = 1; i < steps.length; i += 1) {
    assert.ok(steps[i].exitImpactPct > steps[i - 1].exitImpactPct)
    assert.ok(steps[i].realizedMultiple > steps[i - 1].realizedMultiple)
    assert.ok(steps[i].realizedMultiple < steps[i].multiple)
  }
})

test('exit projection refuses impossible inputs', () => {
  const pool = { quoteReserveUsd: 100_000, tokenPriceUsd: 1 }
  assert.equal(exitProjection(pool, 3_000, 0.5), null)
  assert.equal(exitProjection(pool, 0, 2), null)
  assert.equal(exitProjection({ quoteReserveUsd: 0, tokenPriceUsd: 1 }, 3_000, 2), null)
  assert.equal(exitProjection({ quoteReserveUsd: 100_000, tokenPriceUsd: 0 }, 3_000, 2), null)
})
