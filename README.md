# SPLASH — know your splash before you jump

**A clip-size-aware Solana screener.** Tell it how big your trade is — your *clip* — and how much price
impact you will accept, and it shows you the tokens whose pools can actually absorb that trade, on the way
in and on the way out.

> Built for the **Long Tail: Trading & Financial Markets with CoinGecko Data** hackathon (Superteam Earn ×
> CoinGecko), Trading track.

**Links:** [Repo — yesiambroke/FROGR.IO-SPLASH](https://github.com/yesiambroke/FROGR.IO-SPLASH) ·
[X — @frogr_io](https://x.com/frogr_io) · [frogr.io](https://frogr.io)

**Live demo:** <https://splash.frogr.io> — no install, no key needed. The Quick start below runs this same
repo locally.

![SPLASH board](docs/screenshots/01-board.png)

---

## The problem it solves

Every Solana screener ranks tokens the same way: by market cap, volume, or a 24h move. None of them answer
the question that decides whether you make money: **can this pool take my size without my own order eating
the trade?**

A token with $60k of liquidity is a completely different asset if you trade 0.5 SOL or 15 SOL. Enter too big
and you buy the top; exit too big and you sell the bottom — the slippage hits twice, once on each side. So
traders either scroll past hundreds of names that were never investable for them, or they ape into a pool
that wrecks them on the way out.

SPLASH inverts the question. It starts from **your clip** and has one job: cut the long tail down to the
shortlist you can get in *and* out of, fast — and show the numbers that prove it.

## What it does

- **Clip-aware discovery.** Set a clip (SOL or USD; defaults to **1 SOL**) and a max price impact
  (defaults to **5%**). The board ranks tokens by how much of your clip each pool can absorb.
- **Three views.** `FITS MY CLIP` (only pools that absorb you inside your limit), `MEASURED` (every token
  with a usable pool, impact shown either way), `EVERYTHING`.
- **Four asset classes.** `ALL / MEMES / RWA / MAJORS` — memecoins, tokenized stocks/ETFs/commodities, and
  the big liquid names, classified by mint address or CoinGecko coin id, never by ticker.
- **The full cost picture.** Entry impact, **capacity** at your limit, and the pools that make up the number.
- **An exit plan.** For any token, what selling *your* bag costs if it runs to 2×, 3× or 5× — with the
  realised multiple after the exit's own impact, because the pool's token side is thinner by then.
- **Filters & sort.** Protocol (pump.fun, PumpSwap, Raydium, Meteora, Orca…), age, market cap, volume,
  liquidity, txns; sort on any column. All client-side — changing your clip never hits the network.
- **Trade links.** Straight to Jupiter, or FROGR for pump.fun / PumpSwap launches.

| First visit — the clip lives on a real slider | Token panel — pools + exit plan |
| --- | --- |
| ![Welcome demo](docs/screenshots/03-welcome.png) | ![Token panel](docs/screenshots/02-token-panel.png) |

| Phone |
| --- |
| ![Mobile](docs/screenshots/04-mobile.png) |

---

## Quick start

**Requirements:** Node **20+** (built and tested on Node 22), npm, and a CoinGecko API key with Pro access
(any Analyst/Lite plan, or a hackathon key — the relay calls `pro-api.coingecko.com`).

```bash
npm install                          # workspaces: relay + web

cp relay/.env.example relay/.env     # then paste your key into COINGECKO_API_KEY
npm run dev:relay                    # http://127.0.0.1:8791  (collector + API + WS)
npm run dev:web                      # http://127.0.0.1:5180  (Vite, proxies /api and /ws)
```

Open **http://127.0.0.1:5180**.

The relay warms up in the background: it takes roughly **2–4 minutes** before the board fills out
(discovery → pool scan → metadata → icons). Watch it with:

```bash
curl -s 127.0.0.1:8791/api/health
# {"ok":true,"coingecko":"configured","universe":{"tokens":2139,"shown":1218,"noQ":902,...,"pendingEnum":0}}
```

`pendingEnum` drains to `0` and `shown` climbs as tokens are measured.

### Other commands

```bash
npm run build        # relay (tsc → relay/dist) + web (vite → web/dist)
npm run typecheck    # both workspaces
npm test             # relay impact-math tests (node --test)
```

### Environment

`relay/.env.example` (the only file you need to copy):

```ini
# CoinGecko Pro / Analyst API key. Server-side only — never expose this to the browser.
COINGECKO_API_KEY=

# Relay port — loopback only. Change it if 8791 is already taken on the host.
PORT=8791
```

The key is read **only** by `relay/` and sent to CoinGecko as `x-cg-pro-api-key`. The browser has no key and
never talks to CoinGecko directly — it only sees the relay's `/api` and `/ws`.

## How CoinGecko API is used

CoinGecko is the **only** market-data source in the product: prices, market caps, volumes, trade counts and
pool reserves all come from it. One collector in `relay/` owns the key, paces requests under the plan's
rate limit (440/min with 3 retries on `429`), caches responses in memory per path, and publishes a single
shared snapshot that every visitor is served over HTTP + WebSocket. A request from a browser never
triggers a CoinGecko call.

| Endpoint (Pro API v3) | What SPLASH uses it for |
| --- | --- |
| `GET /onchain/pools/megafilter?networks=solana&...` | **Discovery**, in five slices so the long tail isn't just the top of the volume chart: `volume` (h24 volume ≥ $100k, 15 pages), `active` (h24 txns ≥ 500, 8), `movers` (1h change ≥ 40%, 6), `fresh` (pool created within 24h, 8), `lowcap` (FDV ≤ $250k, 6). Pool address, base/quote mint, reserve, volume, price changes, txns. |
| `GET /onchain/networks/solana/tokens/{mint}/pools?page=1` | **Per-token pool scan.** Every pool a token trades in, so capacity can be aggregated across pools and the best pool identified. |
| `GET /onchain/networks/solana/tokens/multi/{mints}` | **Token metadata** in batches of 30, both for the tracked universe and for freshly discovered mints: name, symbol, logo, market cap, FDV, categories, and the `coingecko_coin_id` that ties a mint to its CoinGecko coin. |
| `GET /onchain/networks/solana/pools/multi/{pools}` | **Pool refresh** (15s) — keeps reserve, volume, price change and txns current without re-discovering. |
| `GET /rwas/markets` | **RWA rail.** Tokenized stocks, ETFs and commodities with their reference price and market cap, matched to Solana mints. |
| `GET /coins/markets?...category=stablecoins` and `GET /coins/markets?order=market_cap_desc` (top 500) | **Classification directory.** Builds the mint → `stable` / `major` map (24h cache) so stablecoins and majors never pollute the memecoin board — matched by mint address, not ticker. |
| `GET /coins/{id}?market_data=false...` | **Category labels** per coin id (meme vs RWA vs major), cached a day per coin. `meme` / `solana meme` wins over other tags. |
| `GET /simple/price?ids=solana&vs_currencies=usd` | **SOL/USD**, so a SOL clip converts to USD and back (every impact number is USD-denominated). |

What we do with the data before it reaches the UI — this is where "the numbers must be right" is decided:

- **Quote side, not total reserve.** A constant-product pool holds equal value on both sides, so the USD
  value you actually trade against is `reserve_in_usd / 2`. Pools under **$1,000** reported reserve are
  ignored as dust.
- **Pool-level, then summed.** A token's quote depth is the sum of its usable pools' quote sides; capacity
  at 5% is `side × 5%`.
- **Wash-trade guard.** A pool reporting **> $5M** reserve with **< 10%** of that in daily volume is treated
  as a fake-liquidity trap (common with copy-ticker tokens whose token side is priced at a self-set
  number), hidden and remembered across restarts.
- **Classification by identity only.** Stablecoins/majors come from the mint→kind directory and coin-id
  categories; tickers are never trusted (XMR/USDC copycats exist).
- **No number without a source.** Tokens with no usable pool show `—` and `N/A` rather than `$0`.

Logo fallback: when CoinGecko has no image for a brand-new mint, the relay asks Jupiter's public lite token
search (`lite-api.jup.ag`) for an icon. That is the only non-CoinGecko data call in the codebase.

Attribution: the board footer carries `coingecko · solana` next to the live status, and every price,
liquidity and market-cap figure on screen comes from CoinGecko.

---

## How Solana is used

SPLASH is read-only on-chain intelligence — no wallet connection, no signature, no custody. It is useful
precisely because you *don't* need to connect anything to know what your trade would do.

- **Solana onchain pools are the unit of analysis.** Every row is a set of Solana pools (`pump-fun`,
  `pumpswap`, `raydium` / `raydium-clmm` / `raydium-launchlab`, `meteora` / `meteora-damm-v2` /
  `meteora-dbc`, `orca`, `stonkfun`, `bags-fm`, `letsbonk-fun`, `moonit`), with their real reserves read
  from CoinGecko's `solana` onchain endpoints. Solana mints are the primary key of the whole universe;
  nothing is keyed by ticker.
- **Solana's own pool mechanics drive the math.** Constant-product depth (`k = x·y`) is used for impact,
  capacity and the exit projection. For pump.fun's bonding curve, depth is derived from the curve's
  *virtual* reserves — virtual SOL × virtual tokens = k, so the SOL side is `√(k·P)`: **30 SOL at launch,
  ~85 SOL at graduation** — which is why a fresh launch is thin no matter how big its market cap looks.
  The welcome demo uses this formula against live pools.
- **Deep links into Solana trading.** Every token opens on **Jupiter** (`jup.ag/tokens/<mint>`) and, when
  its best pool is pump.fun or PumpSwap, on **FROGR** (`frogr.io/token/<mint>`).
- **RWA on Solana.** Tokenized equities (`Backpack Securities` mints such as ANT/SPCX/MU/CRCLX) are
  surfaced with their own category and excluded from the memecoin noise.

The impact model intentionally ignores fees and gas, and CLMM/DLMM pools keep out-of-range liquidity in the
reported reserve — the UI says "pre-fee constant-product estimate" wherever the number appears, and the
token panel's exit note explains the model rather than hiding it.

---

## How it works

```
CoinGecko Pro API
      │  (only the relay holds the key; paced + path-cached)
      ▼
relay/  collector ──► in-memory universe ──► GET /api/board   (gzipped snapshot + ETag)
        (Node 20)      (mint-keyed)          GET /api/token/:mint?clip=..&unit=..&maxImpactPct=..
                                             WS  /ws?since=V   (gzipped delta frames)
      │
      ▼
web/    Vite + React 19 + TypeScript, client-side clip math, 127.0.0.1:5180
        (popovers, filter sheet, token panel, onboarding demo, mobile layout)
```

- **One collector, one snapshot.** Discovery every 60s, pool refresh every 15s, metadata every 5s, icons
  drained at 100ms, publish every 5s. Deltas are buffered so a reconnecting tab catches up with `?since=`.
- **Universe stays large.** The board publishes anything with a usable pool, mcap ≥ $1,000, not stable, not
  a detected trap — ~1,000+ tokens on a normal session.
- **Clip math is client-side.** `impact ≈ clip ÷ quote-side reserve`, summed across a token's pools;
  `capacity = side × maxImpactPct`. Changing the clip re-ranks the whole board with no request.
- **Exit projection.** At price `m×` a constant-product pool holds `T/√m` tokens and `Q·√m` quote; your bag
  is fixed, so selling it back into the thinner token side costs **more** impact than the entry did. The
  panel shows the exit impact, the USD/SOL received, and the realised multiple for 2×, 3×, 5×.
- **Persistence.** Clip settings live in a first-party cookie (`clip_screener_settings`, 1y) mirrored to
  `localStorage`; onboarding is remembered in `splash_onboarded=1`. Nothing personal is stored server-side.

### Repo layout

```
relay/
  src/index.ts       HTTP + WebSocket delivery, health, token detail
  src/universe.ts    collector: discovery, pool registry, classify, publish, wire tuples
  src/market.ts      CoinGecko queries (megafilter, pools, tokens, rwas, categories)
  src/directory.ts   mint → stable / major directory from CoinGecko
  src/coingecko.ts   Pro client: rate gate, path cache, 429 retries
  src/impact.ts      the math: quote side, capacity, entry impact, exit projection
  test/impact.test.mjs
  .env.example
web/
  src/App.tsx        board, filters, sorting, clip pill
  src/Onboarding.tsx first-visit welcome demo (live pools) + spotlight tour
  src/TokenPanel.tsx pools + exit plan + trade links
  src/api.ts         wire protocol, snapshot/delta apply, types
  src/theme.css      the whole look (POND palette)
  public/badges/     protocol marks
docs/screenshots/    the images in this README
```

### API surface (local relay)

| method | path | purpose |
| --- | --- | --- |
| GET | `/api/health` | liveness, whether the CoinGecko key is loaded, universe counters |
| GET | `/api/board` | gzipped snapshot of the whole universe (ETag = snapshot version) |
| GET | `/api/token/:mint?clip=1&unit=SOL&maxImpactPct=5` | one token: pools + exit projection |
| WS | `/ws?since=<version>` | snapshot or delta frames (gzipped JSON, binary) |

---

## Known limits (on purpose, stated up front)

- **Pre-fee, pre-gas, constant-product.** Numbers are an estimate of price impact, not an execution quote.
  Real routers split across pools and charge fees; SPLASH is for discovery and risk, not for settlement.
- **CLMM / DLMM pools** report liquidity that may be out of range, so their real depth is lower than the
  reported reserve suggests. The board uses the reported reserve and labels the model.
- **pump.fun bonding curves.** A curve's depth is virtual SOL (`√(k·P)`), not a vault balance. The welcome
  demo computes it correctly; the board currently still uses CoinGecko's reported reserve for `pump-fun`
  pools, which reads roughly 2.6× harsher than the curve's true depth. This is a known gap, documented
  rather than papered over.
- **Read-only.** No wallet, no transaction building, no key handling.
- **One data source.** If CoinGecko is down or rate-limited, the board stops updating (deltas resume when
  it recovers); there is no fallback feed.

---

## Built during the hackathon

Everything in this repo was written during the hackathon window as a new, standalone
project — not an existing product with a feature bolted on. The build order: relay collector + impact math
→ board UI with clip pill and filters → token panel with the exit plan → classification (stables, majors,
RWA) and liquidity-trap guard → first-visit onboarding with the live clip demo and spotlight tour → mobile
pass.

---

## Data & credits

- Market and onchain data: **CoinGecko API** — <https://www.coingecko.com/en/api> (attribution per
  CoinGecko's attribution guide; the UI shows `coingecko · solana`).
- Brand: **FROGR** (mascot, palette, badges) — SPLASH is FROGR's clip-size board.
- FROGR: [frogr.io](https://frogr.io) · [@frogr_io on X](https://x.com/frogr_io) ·
  [github.com/yesiambroke/FROGR.IO-SPLASH](https://github.com/yesiambroke/FROGR.IO-SPLASH) ·
  [splash.frogr.io](https://splash.frogr.io)
- Built by the FROGR team for the Superteam × CoinGecko **Long Tail** hackathon, Trading track.
