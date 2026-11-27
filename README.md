# BTC 4-Year Cycle Dashboard

A unified decision space for buying and selling Bitcoin across the **4-year market cycle**, combining on-chain valuation, long-term price models, halving/mining dynamics, and macro liquidity into a single **0–100 Cycle Risk / Heat** verdict — with a separate **Tactical / Entry Timing** layer that never pollutes the macro cycle score.

Live deployment: https://btc-cycle-engine.vercel.app

## Cycle Risk Engine (0–100)

| Score | Verdict | Zone Meaning |
|---|---|---|
| `0–20` | **STRONG BUY** | Generational Accumulation Zone |
| `20–40` | **ACCUMULATE** | DCA Value Zone |
| `40–65` | **HOLD** | Mid-Cycle · Stay Positioned |
| `65–80` | **SCALE OUT** | Take Profit Gradually |
| `80–100` | **STRONG SELL** | Cycle Top Danger Zone |

### 4 Weighted Categories (Customizable Live)
1. **On-Chain Valuation (`35%`)**: Canonical MVRV Z-Score, NUPL, Puell Multiple, and true David Puell **Delta Cap** (`Realized Cap − Average Cap`, `Price / Delta Price` ratio) via CoinMetrics `/api/onchain`, with 4-year MA proxy fallback.
2. **Cycle Price Models (`30%`)**: 200-Week MA & Multiple, Pi Cycle Top/Bottom (`111D` vs `350D × 2`), 2-Year MA Multiplier (`2Y` vs `2Y × 5`), Mayer Multiple (`Price / 200D SMA`), BTC Power Law Corridor, ATH Drawdown.
3. **Halving & Mining (`20%`)**: 4-Year Halving Cycle (`0–45w` Early, `45–85w` Profit, `85–140w` Distribution/Bear, `140–208w` DCA with rollover protection), Hash Ribbons (`30D` vs `60D` hashrate SMA on 6-month daily data), Difficulty Adjustment.
4. **Macro Liquidity (`15%`)**: 10Y Real Yield (`DFII10`), M2 Money Supply YoY (`M2SL`), Fed Balance Sheet 4-Week Δ (`WALCL`) with calendar-date lookbacks, and US Dollar Index (`DXY`).

### Separate Tactical / Entry Timing
Short-term signals (Fear & Greed Index, Binance Perpetual Funding Rate, Long/Short Ratio, Taker Buy/Sell Ratio, Open Interest, Daily/Weekly RSI + Divergence, BTC & USDT Dominance, Mempool) are aggregated into an independent `BULLISH / NEUTRAL / BEARISH` timing badge.

### Resilience, Observability & Controls
- **Price Feed Failover**: CoinPaprika primary with automatic Binance 24h ticker fallback and 10s fetch timeouts.
- **Live Feed Health (`16/16`)**: Header status pill reporting live, fallback, or unavailable feeds.
- **Verdict Change Alerts (`🔔`)**: Opt-in browser notifications when the 4-Year Cycle Verdict changes.
- **Snapshot History & CSV Export**: Smart throttling (records on verdict/risk shifts, manual refresh, or every 15m) with one-click CSV export.

## Tech Stack, Security & APIs

- **Frontend**: Pure HTML/CSS/JS — zero runtime dependencies, zero build step, Dark/Light/System theme support, XSS-safe DOM rendering.
- **Vercel Configuration (`vercel.json`)**: Strict security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`) and serverless timeouts.
- **Serverless APIs (Vercel)**:
  - `/api/state` — Unified **Agent API** returning the exact same Cycle Risk (0–100), Verdict, 4 categories, all 16-feed indicators, Tactical Timing, and Feed Health (`?view=summary`, `?format=markdown`, `?section=onchain`, `?weights=35,30,20,15`, `?fresh=1`).
  - `/api/onchain` — CoinMetrics Community API (`CapMVRVCur`, `CapMrktCurUSD`, `SplyCur`, `IssTotUSD`, `TxTfrCnt`)
  - `/api/fred` — FRED Macro Proxy (`M2SL`, `WALCL`, `DFII10`), origin-restricted CORS, requires `FRED_API_KEY` env var.
- **Direct Public APIs**: Binance Spot & Futures, Mempool.space (`6m` hashrate & mempool), CoinPaprika, Alternative.me, Open ER-API, Blockchain.info, TradingView Weekly Widget.

## Agent Access (API, CLI, `llms.txt`, Hermes Skill)

AI agents get the exact same computed verdict and indicator breakdown as the web UI via a single shared scoring engine (`script.js` + `lib/engine.js`):

- **Discovery**: [`llms.txt`](./llms.txt) (served at `/llms.txt`) and [`AGENTS.md`](./AGENTS.md)
- **Hermes / Agent Skill**: [`skills/btc-cycle-engine/SKILL.md`](./skills/btc-cycle-engine/SKILL.md)
- **Agent API**:
  ```bash
  curl -s "https://btc-cycle-engine.vercel.app/api/state?view=summary"
  curl -s "https://btc-cycle-engine.vercel.app/api/state?format=markdown&view=summary"
  curl -s "https://btc-cycle-engine.vercel.app/api/state?section=onchain&weights=40,30,15,15"
  ```
- **Local CLI** (Node >= 20, zero dependencies, auto-loads `.env.local`):
  ```bash
  npm run cli -- --summary
  npm run cli -- --json --summary
  npm run cli -- --remote --json
  npm run cli -- --section models
  ```

## Development, Testing & CI

Set `FRED_API_KEY` in Vercel Project Environment Variables (or pull locally via `vercel env pull`):

```bash
# Syntax check & unit/handler test suite (Node >= 20, zero dependencies)
npm run lint
npm test

# Local static preview (live public feeds work; /api/* requires Vercel CLI)
python3 -m http.server 8080
# or with serverless functions:
vercel dev
```

GitHub Actions (`.github/workflows/ci.yml`) runs `npm run lint` and `npm test` automatically on every push and pull request to `main`.

## Keyboard Shortcuts

- `R` — Force full refresh (bypasses 15-minute slow-data cache)
- `F` — Toggle chart fullscreen
- `?` — Open shortcuts dialog
- `Esc` — Close dialog
