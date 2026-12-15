import { useEffect, useRef, useState } from 'react'

import { Mascot } from './Mascot'

/** First-visit welcome card (with a live clip-impact demo) + the spotlight tour over the board. */

export type TourStep = { sel: string; title: string; body: string }

export const TOUR_STEPS: TourStep[] = [
  {
    sel: '.clip-pill',
    title: 'Your clip',
    body: 'How much you actually trade with, and the most price impact you accept. Starts at 1 SOL · 5% — tap to change either one; every number on the board recalculates live.',
  },
  {
    sel: '.tabs',
    title: 'Asset class',
    body: 'Memes, RWA or Majors — switch without reloading anything.',
  },
  {
    sel: '.seg.tf',
    title: 'Window',
    body: 'Pick the move window — 5m, 1h, 6h or 24h — for the change column.',
  },
  {
    sel: '.fbtn',
    title: 'Filters',
    body: 'Protocol (pump.fun, PumpSwap, Raydium, Meteora, Orca), plus age, market cap, volume, liquidity and txns.',
  },
  {
    sel: '.seg.flip',
    title: 'Views',
    body: 'FITS MY CLIP is the shortlist: only pools that can absorb your clip inside your impact limit. MEASURED adds every token with a pool; EVERYTHING shows all.',
  },
  {
    sel: '.rows .trow',
    title: 'Reading a row',
    body: 'Impact is what your own clip does to the price. Amber = near your limit, red = over it (the pool would eat you on the way in and again on the way out). Capacity is how much that pool can take at your limit.',
  },
  {
    sel: '.pane-head',
    title: 'Sort & trade',
    body: 'Sort by any column (or the dropdown on mobile). Open a token for its pools, exit plan and trade links.',
  },
]

/** One row of the welcome demo — a real pool from the live board. */
export type DemoPool = {
  sym: string
  dex: string
  /** lifecycle stage shown in the chip: 'bonding curve' | 'graduated' | the dex slug */
  stage: string
  /** quote-side depth in USD: the number the impact is measured against */
  depthUsd: number
  note: string
}

const impactText = (v: number): string =>
  v >= 10 ? `${v.toFixed(0)}%` : v >= 1 ? `${v.toFixed(1)}%` : v >= 0.01 ? `${v.toFixed(2)}%` : '≈0%'
const signed = (v: number, dir: '+' | '−'): string => {
  const text = impactText(v)
  return text === '≈0%' ? text : `${dir}${text}`
}
const tripText = (v: number): string => (v < 0.01 ? '≈0%' : `≈ −${impactText(v)}`)

/**
 * The first thing a new visitor sees: the pitch in one line, then a live demo where they drag their
 * clip into three real pools taken off the board — a pump.fun bonding curve, a graduated PumpSwap
 * pool and the deepest pool measured. The board itself is already loading behind it on
 * 1 SOL · 5% defaults; the clip input is optional, never a gate.
 */
export function Welcome({
  solUsd,
  limit,
  pools,
  onStart,
  onSkip,
}: {
  solUsd: number | null
  limit: number
  pools: DemoPool[]
  onStart: () => void
  onSkip: () => void
}) {
  const [clip, setClip] = useState(1)
  const [touched, setTouched] = useState(false)
  const price = solUsd && solUsd > 0 ? solUsd : 200
  const clipUsd = clip * price

  /* One sweep on open so the mechanic shows itself before anyone drags: 1 -> 4.5 SOL and back. */
  useEffect(() => {
    if (touched || pools.length === 0) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const start = Date.now()
    const id = window.setInterval(() => {
      const t = (Date.now() - start) / 2200
      if (t >= 1) {
        window.clearInterval(id)
        setClip(1)
        return
      }
      setClip(Math.round((1 + 3.5 * Math.sin(Math.PI * t)) * 2) / 2)
    }, 60)
    return () => window.clearInterval(id)
  }, [touched, pools.length])

  return (
    <div className="welcome" role="dialog" aria-modal="true" aria-label="Welcome to SPLASH">
      <div className="welcome-card">
        <div className="w-head">
          <Mascot px={3} alive />
          <span className="w-kicker">SPLASH · BY FROGR</span>
        </div>

        <h2>Know your splash before you jump.</h2>
        <p className="w-lede">
          Every trade lands in a pool, and the pool pushes back. Enter too big and you buy the top; exit too big and
          you sell the bottom. SPLASH ranks Solana tokens by the size <b>your</b> clip can absorb both ways, so
          instead of 10,000 names you get the shortlist you can get in and out of without your own order eating the
          trade.
        </p>

        <div className="w-demo">
          <header className="w-demo-head">
            <span className="w-lab">DROP YOUR CLIP</span>
            <b>
              {clip} SOL <small>≈ ${Math.round(clipUsd).toLocaleString('en-US')}</small>
            </b>
          </header>
          <input
            className="w-range"
            type="range"
            min={0.5}
            max={10}
            step={0.5}
            value={clip}
            aria-label="Demo clip size in SOL"
            onChange={(event) => {
              setTouched(true)
              setClip(Number(event.target.value))
            }}
          />
          <div className="w-range-ends">
            <span>0.5 SOL</span>
            <span>10 SOL</span>
          </div>

          <div className="w-pools">
            {pools.length === 0 ? (
              <p className="w-wait">reading the board…</p>
            ) : (
              pools.map((pool) => {
                const entry = (clipUsd / pool.depthUsd) * 100
                const state = entry > limit ? 'over' : entry > limit * 0.8 ? 'tight' : 'fits'
                const fill = Math.min(1, Math.max(0.012, entry / (limit * 2)))
                return (
                  <div className="w-pool" data-state={state} key={`${pool.dex}-${pool.sym}-${pool.depthUsd}`}>
                    <div className="wp-top">
                      <span className="wp-dex">{pool.stage}</span>
                      <b className="wp-sym">{pool.sym}</b>
                      <u>{state === 'fits' ? 'absorbs' : state === 'tight' ? 'tight' : 'wrecks you'}</u>
                    </div>
                    <div className="wp-bar">
                      <i style={{ width: `${fill * 100}%` }} />
                      <s style={{ left: '50%' }} aria-hidden="true" />
                    </div>
                    <div className="wp-foot">
                      <span>
                        in <b>{signed(entry, '+')}</b>
                      </span>
                      <span>
                        out <b>{signed(entry, '−')}</b>
                      </span>
                      <span className="wp-rt">round trip {tripText(entry * 2)}</span>
                    </div>
                    <p className="wp-note">{pool.note}</p>
                  </div>
                )
              })
            )}
          </div>
        </div>

        <div className="w-start">
          <b>Starting clip: 1 SOL · {limit}% max impact</b>
          <span>Optional — change it any time from the pill up top.</span>
        </div>

        <button type="button" className="primary" onClick={onStart}>
          Show me my splash
        </button>
        <button type="button" className="ghost" onClick={onSkip}>
          Skip the tour
        </button>
      </div>
    </div>
  )
}

export function Tour({ steps, onDone }: { steps: TourStep[]; onDone: () => void }) {
  const [i, setI] = useState(0)
  const [rect, setRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const tipRef = useRef<HTMLDivElement | null>(null)
  const [tipH, setTipH] = useState(150)
  const step = steps[Math.min(i, steps.length - 1)]

  useEffect(() => {
    const el = document.querySelector(step.sel)
    if (!el) {
      setRect(null)
      return
    }
    const measure = () => {
      const r = el.getBoundingClientRect()
      setRect({ x: r.x, y: r.y, w: r.width, h: r.height })
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    const id = window.setInterval(measure, 400)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
      window.clearInterval(id)
    }
  }, [step.sel])

  useEffect(() => {
    if (tipRef.current) setTipH(tipRef.current.offsetHeight)
  }, [i, rect])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDone()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onDone])

  const last = i === steps.length - 1
  const next = () => (last ? onDone() : setI(i + 1))
  const back = () => setI(Math.max(0, i - 1))

  const vw = window.innerWidth
  const vh = window.innerHeight
  let left = vw / 2 - 160
  let top = vh / 2 - 80
  if (rect) {
    left = Math.min(Math.max(8, rect.x + rect.w / 2 - 160), vw - 328)
    const below = rect.y + rect.h + 14
    top = below + tipH + 8 <= vh ? below : Math.max(8, rect.y - 14 - tipH)
  }

  return (
    <div className="tour" role="dialog" aria-modal="true" aria-label="SPLASH tour">
      {rect ? (
        <div
          className="tour-spot"
          style={{ left: rect.x - 6, top: rect.y - 6, width: rect.w + 12, height: rect.h + 12 }}
        />
      ) : null}
      <div className="tour-tip glass" ref={tipRef} style={{ left, top, width: 320 }}>
        <header>
          <span className="tour-n">
            {i + 1} / {steps.length}
          </span>
          <button type="button" className="tour-skip" onClick={onDone}>
            skip tour
          </button>
        </header>
        <b>{step.title}</b>
        <p>{step.body}</p>
        <footer>
          {i > 0 ? (
            <button type="button" className="tour-btn" onClick={back}>
              Back
            </button>
          ) : null}
          <button type="button" className="tour-btn tour-next" onClick={next}>
            {last ? 'Got it' : 'Next'}
          </button>
        </footer>
      </div>
    </div>
  )
}
