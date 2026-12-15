import { useEffect, useState } from 'react'

import type { Settings, TokenDetail, TokenNumbers } from './api'
import { DexFlag } from './DexBadge'

const pct = (x: number) => `${x.toFixed(x < 1 ? 3 : 2)}%`

const priceText = (x: number | null): string => {
  if (x == null) return '—'
  if (x >= 1) return `$${x.toFixed(2)}`
  return `$${x.toPrecision(4)}`
}

const shortMint = (mint: string): string => `${mint.slice(0, 4)}…${mint.slice(-4)}`

const usd = (x: number) =>
  x >= 1000
    ? `$${new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 }).format(x)}`
    : `$${x.toFixed(2)}`

const solText = (x: number): string =>
  x >= 1000
    ? `${new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(x)} SOL`
    : `${x.toFixed(x < 10 ? 2 : 1)} SOL`

export function TokenPanel({
  detail,
  error,
  token,
  settings,
  clipUsd,
  solUsd,
  onClose,
}: {
  detail: TokenDetail | null
  error: string | null
  token: TokenNumbers
  settings: Settings
  clipUsd: number | null
  solUsd: number | null
  onClose: () => void
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const t = detail?.token ?? token
  const [copied, setCopied] = useState(false)
  const [imgFailed, setImgFailed] = useState(false)
  const dex = t.bestDex ?? t.bestPool?.dex ?? null
  const dexLower = (dex ?? '').toLowerCase()
  const isPump = dexLower === 'pump-fun' || dexLower === 'pumpswap'
  const jupUrl = `https://jup.ag/tokens/${encodeURIComponent(t.mint)}`
  const frogrUrl = `https://frogr.io/token/${encodeURIComponent(t.mint)}`

  function copyMint() {
    const mark = () => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }
    const text = t.mint
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(mark).catch(() => {
        /* clipboard blocked — say nothing, leave the label as is */
      })
    }
  }

  return (
    <div className="scrim" onClick={onClose}>
      <aside className="panel" role="dialog" aria-label={`${t.symbol} detail`} onClick={(event) => event.stopPropagation()}>
        <div className="panel-top">
          <div className="panel-id">
            <span className="logo plogo">
              {t.imageUrl && !imgFailed ? (
                <img src={t.imageUrl} alt="" referrerPolicy="no-referrer" onError={() => setImgFailed(true)} />
              ) : (
                <span className="logo-fallback">{t.symbol.replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || '?'}</span>
              )}
              <DexFlag dex={dex} />
            </span>
            <div className="panel-headtext">
            <h2>{t.symbol}</h2>
            <div className="sub">
              {t.name ? `${t.name} · ` : ''}
              {priceText(t.priceUsd)} · mcap {usd(t.marketCapUsd ?? t.fdvUsd ?? 0)} · vol {usd(t.volume24Usd)} ·{' '}
              <button
                type="button"
                className={'ca' + (copied ? ' copied' : '')}
                title="Copy contract address"
                onClick={copyMint}
              >
                {copied ? 'copied ✓' : shortMint(t.mint)}
              </button>
            </div>
            </div>
          </div>
          <button className="close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="panel-actions">
          <a className="trade-btn" href={jupUrl} target="_blank" rel="noopener noreferrer">
            <img src="/badges/jupiter.svg" alt="" draggable={false} />
            Trade on Jupiter
          </a>
          {isPump ? (
            <a className="trade-btn" href={frogrUrl} target="_blank" rel="noopener noreferrer">
              <img className="frog" src="/badges/frogr.svg" alt="" draggable={false} />
              Trade on FROGR
            </a>
          ) : null}
        </div>

        <div className="block">
          <dl className="kv">
            <div>
              <dt>Your entry impact</dt>
              <dd>{t.entryImpactPct == null ? '—' : pct(t.entryImpactPct)}</dd>
            </div>
            <div>
              <dt>Capacity at {settings.maxImpactPct}%</dt>
              <dd>
                {t.capacityClip == null
                  ? '—'
                  : settings.unit === 'SOL'
                    ? `${t.capacityClip.toFixed(1)} SOL`
                    : usd(t.capacityClip)}
              </dd>
            </div>
            <div>
              <dt>Measured pools</dt>
              <dd>{t.poolCount}</dd>
            </div>
          </dl>
        </div>

        <div className="block">
          <h3>Pools at your clip</h3>
          <div className="plist">
            {t.pools.slice(0, 6).map((pool) => (
              <div className="prow" key={pool.address}>
                <span>
                  <b>{pool.name}</b>
                  <small>{pool.dex}</small>
                </span>
                <span>
                  {pool.quoteReserveUsd != null && clipUsd != null
                    ? pct((clipUsd / pool.quoteReserveUsd) * 100)
                    : '—'}
                  <small> alone</small>
                </span>
                <span>{(pool.share * 100).toFixed(0)}%</span>
              </div>
            ))}
            {t.pools.length > 6 && (
              <div className="prow more">
                <span>
                  <b>+ {t.pools.length - 6} more measured pools</b>
                  <small>all included in the capacity above</small>
                </span>
                <span>—</span>
                <span>
                  {(t.pools.slice(6).reduce((sum, pool) => sum + pool.share, 0) * 100).toFixed(0)}%
                </span>
              </div>
            )}
            {t.pools.length === 0 && (
              <div className="prow">
                <span>
                  <b>No measured pool</b>
                  <small>reserve missing or under $1,000</small>
                </span>
                <span>—</span>
                <span>—</span>
              </div>
            )}
          </div>
        </div>

        <div className="block">
          <h3>Exit plan — if it runs</h3>
          {detail?.exits?.length ? (
            <table className="exits">
              <thead>
                <tr>
                  <th>If it</th>
                  <th>Exit impact</th>
                  <th>You receive</th>
                  <th>Multiple</th>
                </tr>
              </thead>
              <tbody>
                {detail.exits.map((step) => (
                  <tr key={step.multiple}>
                    <td>{step.multiple}×</td>
                    <td className={step.exitImpactPct > settings.maxImpactPct ? 'worse' : ''}>
                      {pct(step.exitImpactPct)}
                    </td>
                    <td>
                      {usd(step.receivedUsd)}
                      {solUsd ? <small className="sol-amt">≈ {solText(step.receivedUsd / solUsd)}</small> : null}
                    </td>
                    <td>{step.realizedMultiple.toFixed(2)}×</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : error ? (
            <div className="error">{error}</div>
          ) : (
            <div className="empty">Loading exit plan…</div>
          )}
          <p className="note">
            Projection, not a forecast: constant-product pools with k fixed (no LP added or removed, fees and gas
            ignored). Price only rises when the pool's token side shrinks: at m× the pool holds T ÷ √m tokens and Q × √m
            quote. Your bag stays the same size, so selling it into that thinner token side costs more impact than the
            entry did.
          </p>
        </div>
      </aside>
    </div>
  )
}
