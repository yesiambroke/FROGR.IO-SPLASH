import { useEffect, useRef, useState } from 'react'
import './theme.css'

import {
  applyWire,
  fetchBoard,
  fetchToken,
  openSocket,
  type BoardState,
  type BoardToken,
  type Row,
  type Settings,
  type TokenDetail,
} from './api'
import { DexFlag } from './DexBadge'
import { Mascot } from './Mascot'
import { TOUR_STEPS, Tour, Welcome, type DemoPool } from './Onboarding'
import { TokenPanel } from './TokenPanel'

/** Product name — FROGR's clip-size board. */
const PRODUCT = 'SPLASH'

const STORAGE_KEY = 'clip-screener:settings'
/** Same prefs in a first-party cookie — survives private mode / storage clears / other tabs. */
const COOKIE_KEY = 'clip_screener_settings'
/** First visit runs on these — the clip input is optional, never a gate. */
const DEFAULT_SETTINGS: Settings = { clip: 1, unit: 'SOL', maxImpactPct: 5 }
/** Set once the welcome / tour has been seen (365d) so it never shows twice. */
const ONBOARD_KEY = 'splash_onboarded'

function readCookie(name: string): string | null {
  for (const part of document.cookie.split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return decodeURIComponent(rest.join('='))
  }
  return null
}

function writeCookie(name: string, value: string, days = 365): void {
  const expires = new Date(Date.now() + days * 86_400_000).toUTCString()
  document.cookie = `${name}=${encodeURIComponent(value)}; Expires=${expires}; Path=/; SameSite=Lax`
}

function parseSettings(raw: string | null): Settings | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<Settings>
    if (
      typeof parsed.clip === 'number' &&
      parsed.clip > 0 &&
      (parsed.unit === 'SOL' || parsed.unit === 'USD') &&
      typeof parsed.maxImpactPct === 'number' &&
      parsed.maxImpactPct > 0
    ) {
      return { clip: parsed.clip, unit: parsed.unit, maxImpactPct: parsed.maxImpactPct }
    }
  } catch {
    /* corrupt cookie/storage — fall through */
  }
  return null
}

/** Cookie first (the user's ask), localStorage as the backup and a mirror. */
function persistSettings(next: Settings): void {
  const raw = JSON.stringify(next)
  writeCookie(COOKIE_KEY, raw)
  try {
    localStorage.setItem(STORAGE_KEY, raw)
  } catch {
    /* private mode */
  }
}

type Category = 'all' | 'meme' | 'rwa' | 'major'

/** Phones get a 2px-cell mascot so the header lockup still fits next to the clip pill. */
function useCompact(maxWidth = 430): boolean {
  const [compact, setCompact] = useState(() => window.matchMedia(`(max-width: ${maxWidth}px)`).matches)
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${maxWidth}px)`)
    const on = () => setCompact(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [maxWidth])
  return compact
}
type Window = '5m' | '1h' | '6h' | '24h'
type View = 'fits' | 'measured' | 'all'

const WINDOWS: Window[] = ['5m', '1h', '6h', '24h']

/** Filter rows — same layout as frogr's filter panel: min/max inputs + band chips. */
type RangeInput = { min: string; max: string }
type FilterKey = 'age' | 'mc' | 'vol' | 'liq' | 'tx'
type ProtocolKey = 'all' | 'pump-fun' | 'pumpswap' | 'raydium' | 'meteora' | 'orca' | 'other'
const PROTOCOLS: Array<{ key: ProtocolKey; label: string; icon?: string }> = [
  { key: 'all', label: 'any' },
  { key: 'pump-fun', label: 'pump.fun', icon: '/badges/pump-bonding.png' },
  { key: 'pumpswap', label: 'PumpSwap', icon: '/badges/pump-swap.png' },
  { key: 'raydium', label: 'Raydium', icon: '/badges/raydium.webp' },
  { key: 'meteora', label: 'Meteora', icon: '/badges/meteora.webp' },
  { key: 'orca', label: 'Orca', icon: '/badges/orca.webp' },
  { key: 'other', label: 'other' },
]
function protocolOf(dex: string | null): Exclude<ProtocolKey, 'all'> {
  const d = (dex ?? '').toLowerCase()
  if (d === 'pump-fun') return 'pump-fun'
  if (d === 'pumpswap') return 'pumpswap'
  if (d.startsWith('raydium')) return 'raydium'
  if (d.startsWith('meteora')) return 'meteora'
  if (d === 'orca') return 'orca'
  return 'other'
}
type BandDef = { l: string; min: string; max: string }

const FILTER_ROWS: Array<{ key: FilterKey; label: string; unit: string; bands: BandDef[] }> = [
  {
    key: 'age',
    label: 'age',
    unit: 'hrs',
    bands: [
      { l: 'any', min: '', max: '' },
      { l: '<1h', min: '', max: '1' },
      { l: '<6h', min: '', max: '6' },
      { l: '<24h', min: '', max: '24' },
      { l: '<3d', min: '', max: '72' },
    ],
  },
  {
    key: 'mc',
    label: 'market cap',
    unit: '$',
    bands: [
      { l: 'any', min: '', max: '' },
      { l: '>50k', min: '50k', max: '' },
      { l: '>250k', min: '250k', max: '' },
      { l: '>1m', min: '1m', max: '' },
      { l: '>5m', min: '5m', max: '' },
      { l: '>10m', min: '10m', max: '' },
    ],
  },
  {
    key: 'vol',
    label: 'volume',
    unit: '$',
    bands: [
      { l: 'any', min: '', max: '' },
      { l: '>10k', min: '10k', max: '' },
      { l: '>50k', min: '50k', max: '' },
      { l: '>250k', min: '250k', max: '' },
      { l: '>1m', min: '1m', max: '' },
    ],
  },
  {
    key: 'liq',
    label: 'liquidity',
    unit: '$',
    bands: [
      { l: 'any', min: '', max: '' },
      { l: '>5k', min: '5k', max: '' },
      { l: '>10k', min: '10k', max: '' },
      { l: '>50k', min: '50k', max: '' },
      { l: '>100k', min: '100k', max: '' },
      { l: '>1m', min: '1m', max: '' },
    ],
  },
  {
    key: 'tx',
    label: 'txns',
    unit: '',
    bands: [
      { l: 'any', min: '', max: '' },
      { l: '>1k', min: '1k', max: '' },
      { l: '>10k', min: '10k', max: '' },
      { l: '>50k', min: '50k', max: '' },
      { l: '>100k', min: '100k', max: '' },
    ],
  },
]

const EMPTY_FILTERS: Record<FilterKey, RangeInput> = {
  age: { min: '', max: '' },
  mc: { min: '', max: '' },
  vol: { min: '', max: '' },
  liq: { min: '', max: '' },
  tx: { min: '', max: '' },
}

/** "20k" → 20000, "1.5m" → 1500000, "$30,000" → 30000; blank/garbage → null. */
function parseAmount(text: string): number | null {
  const s = text.trim().toLowerCase().replace(/[$,\s]/g, '')
  if (!s) return null
  const m = /^([0-9]*\.?[0-9]+)([kmb])?$/.exec(s)
  if (!m) return null
  const mult = m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : m[2] === 'b' ? 1e9 : 1
  const v = Number(m[1]) * mult
  return Number.isFinite(v) ? v : null
}

function inRange(value: number | null, range: RangeInput): boolean {
  const min = parseAmount(range.min)
  const max = parseAmount(range.max)
  if (min == null && max == null) return true
  if (value == null) return false
  if (min != null && value < min) return false
  if (max != null && value > max) return false
  return true
}

const rangeActive = (range: RangeInput): boolean => parseAmount(range.min) != null || parseAmount(range.max) != null

/** Clipboard with a legacy fallback for non-secure contexts. */
function fallbackCopy(text: string): boolean {
  try {
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    el.remove()
    return ok
  } catch {
    return false
  }
}

const filterValue = (r: Row, key: FilterKey): number | null =>
  key === 'age'
    ? r.ageHours
    : key === 'mc'
      ? r.marketCapUsd
      : key === 'vol'
        ? r.volume24Usd
        : key === 'liq'
          ? r.quoteReserveUsd
          : r.txns24

/** Defaults seed the first visit; `stored` tells the welcome card whether this is really a first run. */
function loadSettings(): { settings: Settings; stored: boolean } {
  const fromCookie = parseSettings(readCookie(COOKIE_KEY))
  if (fromCookie) return { settings: fromCookie, stored: true }
  try {
    const stored = parseSettings(localStorage.getItem(STORAGE_KEY))
    if (stored) {
      writeCookie(COOKIE_KEY, JSON.stringify(stored))
      return { settings: stored, stored: true }
    }
  } catch {
    /* private mode etc. */
  }
  return { settings: DEFAULT_SETTINGS, stored: false }
}

const compactNumber = (n: number, digits = 1): string =>
  new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: digits }).format(n)

const compactUsd = (n: number | null): string => {
  if (n == null) return '—'
  if (n >= 1000) return `$${compactNumber(n)}`
  return n >= 1 ? `$${n.toFixed(2)}` : `$${n.toPrecision(2)}`
}

const priceText = (n: number | null): string => {
  if (n == null) return '—'
  if (n >= 1000) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`
  if (n >= 1) return `$${n.toFixed(2)}`
  if (n >= 0.001) return `$${n.toFixed(4)}`
  if (n >= 0.0001) return `$${n.toPrecision(3)}`
  return `$${n.toFixed(Math.min(12, Math.ceil(-Math.log10(n)) + 2))}`
}

const pctText = (n: number | null): string => {
  if (n == null) return '—'
  const sign = n > 0 ? '+' : ''
  if (Math.abs(n) >= 1000) return `${sign}${compactNumber(n)}%`
  return `${sign}${n.toFixed(Math.abs(n) < 10 ? 2 : 1)}%`
}

/** FROGR's heat: the pill warms up as the move gets bigger, capped at ~20%, with a floor so every move reads. */
const heat = (v: number | null): string | undefined => {
  if (v == null) return undefined
  const amount = Math.max(8, Math.round(Math.min(Math.abs(v) / 70, 1) * 14))
  return `color-mix(in srgb, var(${v >= 0 ? '--pos' : '--neg'}) ${amount}%, transparent)`
}

const ageText = (h: number | null): string => {
  if (h == null) return '—'
  if (h < 1) return `${Math.max(1, Math.round(h * 60))}m`
  return h < 24 ? `${Math.round(h)}h` : `${Math.round(h / 24)}d`
}

const impactText = (pct: number | null): string => {
  if (pct == null) return '—'
  if (pct < 0.0001) return '<0.0001%'
  return `${pct.toFixed(pct < 1 ? (pct < 0.01 ? 4 : 3) : 2)}%`
}

const capText = (t: Row, unit: Settings['unit']): string => {
  if (t.capacityClip == null) return '—'
  if (unit !== 'SOL') return compactUsd(t.capacityClip)
  if (t.capacityClip >= 1000) return `${compactNumber(t.capacityClip)} SOL`
  return `${t.capacityClip.toFixed(t.capacityClip < 10 ? 1 : 0)} SOL`
}

const changeOf = (t: Row, win: Window): number | null =>
  win === '5m' ? t.change5m : win === '1h' ? t.change1h : win === '6h' ? t.change6h : t.change24h

type SortKey = 'token' | 'mcap' | 'price' | 'age' | 'txns' | 'volume' | 'pct' | 'liq' | 'impact' | 'cap'
type Sort = { key: SortKey; dir: 1 | -1 }

function sortField(t: Row, key: SortKey, win: Window): number | string | null {
  switch (key) {
    case 'token':
      return t.symbol.toLowerCase()
    case 'mcap':
      return t.marketCapUsd ?? t.fdvUsd
    case 'price':
      return t.priceUsd
    case 'age':
      return t.ageHours
    case 'txns':
      return t.txns24
    case 'volume':
      return t.volume24Usd
    case 'pct':
      return changeOf(t, win)
    case 'liq':
      return t.quoteReserveUsd
    case 'impact':
      return t.entryImpactPct
    case 'cap':
      return t.capacityClip
  }
}

function compareRows(a: Row, b: Row, sort: Sort, win: Window): number {
  const av = sortField(a, sort.key, win)
  const bv = sortField(b, sort.key, win)
  if (av == null && bv == null) return 0
  if (av == null) return 1
  if (bv == null) return -1
  if (typeof av === 'string' || typeof bv === 'string') {
    return String(av).localeCompare(String(bv)) * sort.dir
  }
  return ((av as number) - (bv as number)) * sort.dir
}

/** Clip math is pure arithmetic on the snapshot — no request when the user changes clip. */
function enrich(t: BoardToken, clipUsd: number | null, solUsd: number | null, tol: number, unit: Settings['unit']): Row {
  const q = t.quoteReserveUsd
  const impact = q != null && q > 0 && clipUsd != null && Number.isFinite(clipUsd) ? (clipUsd / q) * 100 : null
  const capacityUsd = q != null ? q * (tol / 100) : null
  const capacityClip =
    capacityUsd == null ? null : unit === 'SOL' ? (solUsd ? capacityUsd / solUsd : null) : capacityUsd
  return {
    ...t,
    ageHours: t.createdAt ? (Date.now() - t.createdAt) / 3_600_000 : null,
    entryImpactPct: impact,
    capacityClip,
    fits: impact != null && impact <= tol,
    measured: q != null,
    fdvUsd: null,
    pools: [],
  }
}

/**
 * pump.fun's bonding curve holds *virtual* SOL: virtualSol × virtualTokens = k is fixed, so the SOL
 * side is √(k·P). That puts a curve at 30 SOL of depth when it launches and ~85 SOL at graduation —
 * that number, not a vault balance, is what a curve trade moves against.
 */
const CURVE_K = 30 * 1_073_000_000
const curveDepthSol = (priceSol: number): number => Math.min(90, Math.max(30, Math.sqrt(CURVE_K * priceSol)))

/**
 * Three real pools for the welcome demo, one per lifecycle stage:
 * a live bonding-curve launch, a graduated PumpSwap pool of median size, and the deepest pool on the
 * board. Every number the card shows comes from the board snapshot.
 */
function buildDemoPools(rows: Row[], solUsd: number | null): DemoPool[] {
  if (!solUsd || rows.length === 0) return []
  const pools: DemoPool[] = []

  const curves = rows.filter((r) => r.bestDex === 'pump-fun' && (r.priceUsd ?? 0) > 0)
  if (curves.length > 0) {
    const fresh = curves.reduce((a, b) => ((b.createdAt ?? 0) > (a.createdAt ?? 0) ? b : a))
    const depthSol = curveDepthSol((fresh.priceUsd as number) / solUsd)
    pools.push({
      sym: fresh.symbol,
      dex: 'pump-fun',
      stage: 'pump.fun',
      depthUsd: depthSol * solUsd,
      note: `bonding curve · ${Math.round(depthSol)} SOL virtual depth`,
    })
  }

  const graduated = rows.filter((r) => r.bestDex === 'pumpswap' && (r.quoteReserveUsd ?? 0) > 0)
  if (graduated.length > 0) {
    const sizes = graduated.map((r) => r.quoteReserveUsd as number).sort((a, b) => a - b)
    const median = sizes[Math.floor(sizes.length / 2)]
    const mid = graduated.reduce((a, b) =>
      Math.abs((b.quoteReserveUsd as number) - median) < Math.abs((a.quoteReserveUsd as number) - median) ? b : a,
    )
    pools.push({
      sym: mid.symbol,
      dex: 'pumpswap',
      stage: 'pumpswap',
      depthUsd: mid.quoteReserveUsd as number,
      note: 'graduated · real AMM pool',
    })
  }

  const deepPools = rows.filter(
    (r) => (r.quoteReserveUsd ?? 0) > 0 && r.bestDex != null && !r.bestDex.startsWith('pump'),
  )
  if (deepPools.length > 0) {
    const deep = deepPools.reduce((a, b) => ((b.quoteReserveUsd as number) > (a.quoteReserveUsd as number) ? b : a))
    pools.push({
      sym: deep.symbol,
      dex: deep.bestDex as string,
      stage: (deep.bestDex as string).replace(/-/g, ' '),
      depthUsd: deep.quoteReserveUsd as number,
      note: 'deepest measured pool on the board',
    })
  }

  return pools
}

function FunnelIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 5h18l-7 8v6l-4 2v-8L3 5z" />
    </svg>
  )
}

function Logo({ token }: { token: Pick<Row, 'symbol' | 'imageUrl' | 'category' | 'bestDex'> }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="logo">
      {token.imageUrl && !failed ? (
        <img src={token.imageUrl} alt="" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        <span className="logo-fallback">{token.symbol.replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || '?'}</span>
      )}
      <DexFlag dex={token.bestDex} />
    </span>
  )
}

/** One filter row — min/max inputs + band chips, same as frogr's filter panel. */
function FilterRow({
  row,
  rng,
  set,
}: {
  row: (typeof FILTER_ROWS)[number]
  rng: RangeInput
  set: (r: RangeInput) => void
}) {
  return (
    <div className="fp-row">
      <span className="fp-lbl">{row.label}</span>

      <div className="fp-range">
        <input
          className="fp-in"
          value={rng.min}
          placeholder="min"
          inputMode="text"
          spellCheck={false}
          aria-label={`Minimum ${row.label}`}
          onChange={(event) => set({ ...rng, min: event.target.value })}
        />
        <span className="fp-dash">–</span>
        <input
          className="fp-in"
          value={rng.max}
          placeholder="max"
          inputMode="text"
          spellCheck={false}
          aria-label={`Maximum ${row.label}`}
          onChange={(event) => set({ ...rng, max: event.target.value })}
        />
        {row.unit && <span className="fp-unit">{row.unit}</span>}
      </div>

      <div className="fp-chips">
        {row.bands.map((b) => (
          <button
            key={b.l}
            type="button"
            className={'chip' + (rng.min === b.min && rng.max === b.max ? ' on' : '')}
            onClick={() => set({ min: b.min, max: b.max })}
          >
            {b.l}
          </button>
        ))}
      </div>
    </div>
  )
}

function ClipEditor({
  settings,
  onChange,
  onClose,
}: {
  settings: Settings
  onChange: (next: Settings) => void
  onClose: () => void
}) {
  const [clipText, setClipText] = useState(String(settings.clip))
  const [unit, setUnit] = useState<Settings['unit']>(settings.unit)
  const [tolText, setTolText] = useState(String(settings.maxImpactPct))

  const clip = Number(clipText)
  const tol = Number(tolText)
  const clipOk = Number.isFinite(clip) && clip > 0
  const tolOk = Number.isFinite(tol) && tol > 0 && tol <= 50

  /* Live apply: the board is computed client-side, so every valid keystroke re-ranks it. */
  useEffect(() => {
    if (clipOk && tolOk) onChange({ clip, unit, maxImpactPct: tol })
  }, [clipText, unit, tolText])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="clip-pop glass" role="dialog" aria-label="Clip settings">
      <header className="fp-head">
        <b>clip settings</b>
        <span className="fp-n">live</span>
        <button type="button" className="fp-x" onClick={onClose} aria-label="Close clip settings">
          ✕
        </button>
      </header>

      <div className="cp-row">
        <span className="fp-lbl">clip size</span>
        <input
          className="cp-in"
          value={clipText}
          onChange={(event) => setClipText(event.target.value.replace(/[^\d.]/g, ''))}
          inputMode="decimal"
          aria-label="Clip size"
          autoComplete="off"
        />
        <div className="seg" role="group" aria-label="Clip unit">
          {(['SOL', 'USD'] as const).map((value) => (
            <button type="button" key={value} aria-pressed={unit === value} onClick={() => setUnit(value)}>
              {value}
            </button>
          ))}
        </div>
      </div>

      <div className="cp-row">
        <span className="fp-lbl">max impact</span>
        <span className="cp-tol">
          <input
            className="cp-in"
            value={tolText}
            onChange={(event) => setTolText(event.target.value.replace(/[^\d.]/g, ''))}
            inputMode="decimal"
            aria-label="Max price impact percent"
            autoComplete="off"
          />
          <i>%</i>
        </span>
        <div className="seg" role="group" aria-label="Max price impact presets">
          {[1, 3, 5, 10].map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={tol === value}
              onClick={() => setTolText(String(value))}
            >
              {value}
            </button>
          ))}
        </div>
      </div>

      {clipOk && tolOk ? (
        <p className="cp-hint">board updates live</p>
      ) : (
        <p className="cp-err">clip must be above 0 · impact 0–50%</p>
      )}
    </div>
  )
}

export function App() {
  /* The board is usable on first paint: 1 SOL · 5% until the visitor changes it. */
  const [boot] = useState(loadSettings)
  const [settings, setSettings] = useState<Settings>(boot.settings)
  const [clipOpen, setClipOpen] = useState(false)
  const [welcomeOn, setWelcomeOn] = useState(() => !boot.stored && !readCookie(ONBOARD_KEY))
  const [tourOn, setTourOn] = useState(false)
  const [board, setBoard] = useState<BoardState | null>(null)
  const [conn, setConn] = useState<'connecting' | 'live' | 'reconnecting'>('connecting')
  const [loadError, setLoadError] = useState<string | null>(null)
  const compact = useCompact()
  const boardRef = useRef<BoardState | null>(null)

  const [category, setCategory] = useState<Category>('all')
  const [win, setWin] = useState<Window>('24h')
  const [view, setView] = useState<View>('fits')
  const [filters, setFilters] = useState<Record<FilterKey, RangeInput>>(EMPTY_FILTERS)
  const [protocols, setProtocols] = useState<Array<Exclude<ProtocolKey, 'all'>>>([])
  const toggleProtocol = (key: Exclude<ProtocolKey, 'all'>) =>
    setProtocols((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
  const [filterOpen, setFilterOpen] = useState(false)
  const [sort, setSort] = useState<Sort>({ key: 'volume', dir: -1 })
  const toggleSort = (key: SortKey) =>
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 1 ? -1 : 1 } : { key, dir: key === 'token' ? 1 : -1 }))

  const setFilter = (key: FilterKey, rng: RangeInput) => setFilters((prev) => ({ ...prev, [key]: rng }))
  const activeFilters = FILTER_ROWS.filter((row) => rangeActive(filters[row.key])).length + (protocols.length > 0 ? 1 : 0)

  const [selected, setSelected] = useState<Row | null>(null)
  const [detail, setDetail] = useState<TokenDetail | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const copyTimer = useRef<number | null>(null)

  function copyMint(mint: string) {
    const mark = () => {
      setCopied(mint)
      if (copyTimer.current) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied((cur) => (cur === mint ? null : cur)), 1500)
    }
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(mint).then(mark, () => {
        if (fallbackCopy(mint)) mark()
      })
    } else if (fallbackCopy(mint)) {
      mark()
    }
  }

  useEffect(() => {
    boardRef.current = board
  }, [board])

  /* One socket for the tab: snapshot on the first message, deltas after that. */
  useEffect(() => {
    let alive = true
    let sock: WebSocket | null = null
    let retry: ReturnType<typeof setTimeout> | null = null
    let attempt = 0

    const connect = () => {
      if (!alive) return
      sock = openSocket({
        since: boardRef.current?.version ?? null,
        onOpen: () => {
          attempt = 0
          if (alive) setConn('live')
        },
        onClose: () => {
          if (!alive) return
          setConn('reconnecting')
          const delay = Math.min(15_000, 500 * 2 ** Math.min(attempt, 5)) + Math.random() * 400
          attempt += 1
          retry = setTimeout(connect, delay)
        },
        onMessage: (msg) => {
          if (alive) setBoard((prev) => applyWire(msg, prev))
        },
      })
    }

    fetchBoard()
      .then((snap) => {
        if (!alive) return
        setLoadError(null)
        setBoard(snap)
        connect()
      })
      .catch((problem: Error) => {
        if (!alive) return
        setLoadError(problem.message)
        connect() // the socket still delivers a snapshot if the HTTP GET failed
      })

    return () => {
      alive = false
      sock?.close()
      if (retry) clearTimeout(retry)
    }
  }, [])

  /* First visit (or an old visitor who never saw it): run the spotlight tour once the board is up.
     Depend on "has a board" (a boolean), not the board object — deltas replace it every few seconds
     and would keep resetting the timer. */
  const hasBoard = board !== null
  useEffect(() => {
    if (tourOn || welcomeOn || !hasBoard) return
    if (readCookie(ONBOARD_KEY)) return
    const timer = window.setTimeout(() => setTourOn(true), 700)
    return () => window.clearTimeout(timer)
  }, [tourOn, welcomeOn, hasBoard])

  function finishTour() {
    writeCookie(ONBOARD_KEY, '1')
    setTourOn(false)
  }

  useEffect(() => {
    if (!selected || !settings) {
      setDetail(null)
      return
    }
    let live = true
    setDetail(null)
    setDetailError(null)
    fetchToken(selected.mint, settings)
      .then((result) => {
        if (live) setDetail(result)
      })
      .catch((problem: Error) => {
        if (live) setDetailError(problem.message)
      })
    return () => {
      live = false
    }
  }, [selected, settings])

  function applySettings(next: Settings) {
    persistSettings(next)
    setSettings((prev) =>
      prev.clip === next.clip && prev.unit === next.unit && prev.maxImpactPct === next.maxImpactPct ? prev : next,
    )
  }

  const solUsd = board?.solUsd ?? null
  const clipUsd = settings.unit === 'USD' ? settings.clip : solUsd ? settings.clip * solUsd : null

  const rowsAll: Row[] = []
  if (board) {
    for (const t of board.tokens.values()) rowsAll.push(enrich(t, clipUsd, solUsd, settings.maxImpactPct, settings.unit))
  }
  const counts = { meme: 0, rwa: 0, major: 0 }
  for (const r of rowsAll) counts[r.category] += 1

  /* The welcome card demos the real thing: three pools off this snapshot. */
  const demoPools = buildDemoPools(rowsAll, solUsd)

  const rows = rowsAll
    .filter((r) => category === 'all' || r.category === category)
    .filter((r) =>
      FILTER_ROWS.every((row) => !rangeActive(filters[row.key]) || inRange(filterValue(r, row.key), filters[row.key])),
    )
    .filter((r) => protocols.length === 0 || protocols.includes(protocolOf(r.bestDex)))
    .filter((r) => (view === 'fits' ? r.fits : view === 'measured' ? r.measured : true))
    .sort((a, b) => compareRows(a, b, sort, win))

  const topbar = (
    <header className="topbar glass">
      <div className="brand">
        <Mascot px={compact ? 2 : 3} alive={conn === 'live'} />
        <span className="brand-name">FROGR</span>
        <i className="brand-sep" aria-hidden="true" />
        <span className="brand-prod">{PRODUCT}</span>
      </div>
      <div className="top-right">
        {solUsd ? (
          <span className="sol-tick">
            SOL <b>${solUsd.toFixed(2)}</b>
          </span>
        ) : null}
        {settings ? (
          <button
            className="clip-pill"
            onClick={() => setClipOpen((v) => !v)}
            aria-expanded={clipOpen}
            title="Change your clip"
          >
            <span>
              <span className="pl">CLIP </span>
              <b>
                {settings.clip} {settings.unit}
              </b>
            </span>
            <i />
            <span>
              <span className="pl">MAX </span>
              <b>{settings.maxImpactPct}%</b>
            </span>
            <u>{clipOpen ? 'close' : 'edit'}</u>
          </button>
        ) : null}
      </div>
    </header>
  )

  return (
    <div className="app">
      <div className="atmos" aria-hidden="true">
        <span className="blob blob-1" />
        <span className="blob blob-2" />
        <span className="blob blob-3" />
      </div>
      {topbar}
      {welcomeOn ? (
        <Welcome
          solUsd={solUsd}
          limit={settings.maxImpactPct}
          pools={demoPools}
          onStart={() => setWelcomeOn(false)}
          onSkip={() => {
            writeCookie(ONBOARD_KEY, '1')
            setWelcomeOn(false)
          }}
        />
      ) : null}
      {tourOn ? <Tour steps={TOUR_STEPS} onDone={finishTour} /> : null}
      {clipOpen && (
        <>
          <div className="fbd" onClick={() => setClipOpen(false)} />
          <ClipEditor settings={settings} onChange={applySettings} onClose={() => setClipOpen(false)} />
        </>
      )}

      <div className="controls">
        <div className="tabs" role="tablist" aria-label="Category">
          {(
            [
              ['all', 'ALL'],
              ['meme', 'MEMES'],
              ['rwa', 'RWA'],
              ['major', 'MAJORS'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              role="tab"
              aria-selected={category === key}
              className={'tab' + (category === key ? ' on' : '')}
              onClick={() => setCategory(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="seg tf" role="group" aria-label="Change window">
          {WINDOWS.map((w) => (
            <button key={w} aria-pressed={win === w} onClick={() => setWin(w)}>
              {w.toUpperCase()}
            </button>
          ))}
        </div>

        <div className="fwrap">
          <button
            type="button"
            className={'fbtn' + (activeFilters ? ' on' : '')}
            onClick={() => setFilterOpen((v) => !v)}
            aria-expanded={filterOpen}
            aria-label="Filters"
            title="Filters"
          >
            <FunnelIcon />
            {activeFilters > 0 && <b>{activeFilters}</b>}
          </button>

          {filterOpen && (
            <>
              <div className="fbd" onClick={() => setFilterOpen(false)} />
              <div className="fpanel glass" role="dialog" aria-label="Token filters">
                <header className="fp-head">
                  <b>filters</b>
                  <span className="fp-n">
                    {rows.length} of {rowsAll.length}
                  </span>
                  <button
                    type="button"
                    className="fp-act"
                    onClick={() => {
                      setFilters(EMPTY_FILTERS)
                      setProtocols([])
                    }}
                    disabled={!activeFilters}
                  >
                    clear
                  </button>
                  <button type="button" className="fp-x" onClick={() => setFilterOpen(false)} aria-label="Close filters">
                    ✕
                  </button>
                </header>
                <div className="fp-row">
                  <span className="fp-lbl">protocol</span>
                  <div className="fp-chips">
                    {PROTOCOLS.map(({ key, label, icon }) => {
                      const on = key === 'all' ? protocols.length === 0 : protocols.includes(key)
                      const click = () => (key === 'all' ? setProtocols([]) : toggleProtocol(key))
                      return icon ? (
                        <button
                          key={key}
                          type="button"
                          className={'pchip' + (on ? ' on' : '')}
                          title={label}
                          aria-label={label}
                          aria-pressed={on}
                          onClick={click}
                        >
                          <img src={icon} alt="" draggable={false} />
                        </button>
                      ) : (
                        <button
                          key={key}
                          type="button"
                          className={'chip' + (on ? ' on' : '')}
                          aria-pressed={on}
                          onClick={click}
                        >
                          {label}
                        </button>
                      )
                    })}
                  </div>
                </div>
                {FILTER_ROWS.map((row) => (
                  <FilterRow
                    key={row.key}
                    row={row}
                    rng={filters[row.key]}
                    set={(r) => setFilter(row.key, r)}
                  />
                ))}
                <button type="button" className="fp-done" onClick={() => setFilterOpen(false)}>
                  show {rows.length} tokens
                </button>
              </div>
            </>
          )}
        </div>

        <div className="seg flip" role="group" aria-label="Board view">
          {(
            [
              ['fits', 'FITS MY CLIP'],
              ['measured', 'MEASURED'],
              ['all', 'EVERYTHING'],
            ] as const
          ).map(([key, label]) => (
            <button key={key} aria-pressed={view === key} onClick={() => setView(key)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <section className="pane glass">
        <div className="pane-head">
          <h2>{PRODUCT}</h2>
          <span className="count">{rows.length}</span>
          <label className="msort">
            <select
              aria-label="Sort board"
              value={`${sort.key}:${sort.dir}`}
              onChange={(event) => {
                const [key, dir] = event.target.value.split(':')
                setSort({ key: key as SortKey, dir: dir === '1' ? 1 : -1 })
              }}
            >
              {(
                [
                  ['volume', 'volume', -1],
                  ['mcap high', 'mcap', -1],
                  ['mcap low', 'mcap', 1],
                  ['24h %', 'pct', -1],
                  ['impact low', 'impact', 1],
                  ['liquidity', 'liq', -1],
                  ['txns', 'txns', -1],
                  ['age new', 'age', 1],
                ] as const
              ).map(([label, key, dir]) => (
                <option key={label} value={`${key}:${dir}`}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <span className="sort">
            {clipUsd != null && Number.isFinite(clipUsd) ? (
              <>
                <b>${compactNumber(clipUsd, 0)}</b> per clip ·{' '}
              </>
            ) : null}
            {board
              ? `updated ${new Date(board.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
              : 'loading'}
          </span>
        </div>
        <div className="tchdr">
          {(
            [
              ['token', 'token', 'c-token'],
              ['mcap', 'mcap', 'c-mcap'],
              ['price', 'price', 'c-price'],
              ['age', 'age', 'c-age'],
              ['txns', 'txns', 'c-txns'],
              ['volume', 'volume', 'c-vol'],
              ['pct', win.toUpperCase(), 'c-pct'],
              ['liq', 'liquidity', 'c-liq'],
              [
                'impact',
                'impact',
                'c-impact',
                'impact ≈ clip ÷ quote-side reserve, summed across every measured pool. Pools under $1,000 reserve are excluded. Pre-fee constant-product estimate.',
              ],
              ['cap', 'capacity', 'c-cap'],
            ] as const
          ).map(([key, label, cls, title]) => (
            <button
              key={key}
              type="button"
              className={cls}
              title={title ?? `Sort by ${label}`}
              data-sorted={sort.key === key ? 'true' : undefined}
              onClick={() => toggleSort(key)}
            >
              {label}
              {sort.key === key ? <span className="sort-arrow">{sort.dir === 1 ? '▲' : '▼'}</span> : null}
            </button>
          ))}
          <i className="c-act" />
        </div>

        <div className="rows">
          {loadError && !board && <div className="error">{loadError}</div>}
          {!board && !loadError && <div className="empty">connecting to the board…</div>}

          {board &&
            rows.map((token) => {
              const chg = changeOf(token, win)
              const over = token.entryImpactPct != null && token.entryImpactPct > settings.maxImpactPct
              const warn =
                token.entryImpactPct != null &&
                token.entryImpactPct <= settings.maxImpactPct &&
                token.entryImpactPct > settings.maxImpactPct * 0.8
              return (
                <div
                  key={token.id}
                  className="trow"
                  data-measured={token.measured}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelected(token)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setSelected(token)
                    }
                  }}
                >
                  <span className="c-token">
                    <Logo token={token} />
                    <span className="tident">
                      <span className="tsym">
                        {token.symbol}
                        {token.category === 'rwa' ? <span className="cat-chip">RWA</span> : null}
                        <span className="mcap-inline">{compactUsd(token.marketCapUsd ?? token.fdvUsd)}</span>
                      </span>
                      <span className="tmeta">
                        {token.name}
                        <em>
                          {token.bestDex ?? '—'} ·{' '}
                          <button
                            type="button"
                            className={'ca' + (copied === token.mint ? ' copied' : '')}
                            title="Copy contract address"
                            onClick={(event) => {
                              event.stopPropagation()
                              copyMint(token.mint)
                            }}
                            onKeyDown={(event) => event.stopPropagation()}
                          >
                            {copied === token.mint
                              ? 'copied ✓'
                              : `${token.mint.slice(0, 4)}…${token.mint.slice(-4)}`}
                          </button>
                        </em>
                      </span>
                    </span>
                  </span>

                  <span className="c-mcap">{compactUsd(token.marketCapUsd ?? token.fdvUsd)}</span>
                  <span className="c-price">{priceText(token.priceUsd)}</span>
                  <span className="c-age">{ageText(token.ageHours)}</span>
                  <span className="c-txns">{token.txns24 ? compactNumber(token.txns24) : '—'}</span>
                  <span className="c-vol">{compactUsd(token.volume24Usd)}</span>
                  <span
                    className="c-pct"
                    data-up={chg != null ? chg >= 0 : undefined}
                    style={{ background: heat(chg) }}
                  >
                    {pctText(chg)}
                  </span>
                  <span className="c-liq">{compactUsd(token.quoteReserveUsd)}</span>
                  <span
                    className="c-impact"
                    data-over={over}
                    data-warn={warn}
                    data-none={token.entryImpactPct == null}
                  >
                    {impactText(token.entryImpactPct)}
                  </span>
                  <span className="c-cap">{capText(token, settings.unit)}</span>
                  <span className="c-act">
                    {token.measured ? (
                      <span className="act" data-ok={token.fits} title="Open the exit plan for your clip">
                        PLAN
                      </span>
                    ) : (
                      <span
                        className="act"
                        data-ok="none"
                        title="No pool with a credible reported reserve — no number is published."
                      >
                        N/A
                      </span>
                    )}
                    <a
                      className="act jup"
                      href={`https://jup.ag/tokens/${encodeURIComponent(token.mint)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Trade on Jupiter"
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      ↗
                    </a>
                  </span>
                </div>
              )
            })}

          {board && rows.length === 0 && (
            <div className="empty">Nothing in this view. Try a smaller clip, a wider filter or a higher impact tolerance.</div>
          )}
        </div>
      </section>

      <footer className="statusbar">
        <span className="sd" />
        <span className="sf">{conn === 'live' ? 'live' : conn}</span>
        <span className="sep">/</span>
        <span className="sf">{solUsd ? `sol $${solUsd.toFixed(2)}` : 'sol —'}</span>
        <span className="sep">/</span>
        <span className="sf">
          {counts.meme} memes / {counts.rwa} rwa / {counts.major} majors
        </span>
        <span className="foot-brand">{PRODUCT.toLowerCase()}</span>
        <span className="right sf">coingecko · solana</span>
      </footer>

      {selected && (
        <TokenPanel
          detail={detail}
          error={detailError}
          token={selected}
          settings={settings}
          clipUsd={clipUsd}
          solUsd={solUsd}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  )
}
