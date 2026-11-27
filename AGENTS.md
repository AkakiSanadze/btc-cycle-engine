# AGENTS.md — BTC 4-Year Cycle Engine

Instructions for AI agents using or modifying this repository.

## What This Project Does

A zero-dependency Bitcoin 4-year cycle valuation & risk dashboard deployed on Vercel (`https://btc-cycle-engine.vercel.app`). It aggregates 16 live, on-chain, mining, and macro feeds into:
1. **4-Year Cycle Risk (`0–100`) & Verdict** (`STRONG BUY`, `ACCUMULATE`, `HOLD`, `SCALE OUT`, `STRONG SELL`) across 4 weighted categories (`onchain: 35`, `cycleModels: 30`, `halvingMining: 20`, `macro: 15`).
2. **Tactical Entry Timing (`0–100`)** (`BULLISH`, `NEUTRAL`, `BEARISH`) — strictly separated from the macro Cycle Risk score.

## Using the Engine as an Agent (Read-Only)

Prefer the Agent API or CLI over scraping HTML or re-implementing indicator math:

```bash
# Fast remote Agent API (cached 60s at Vercel edge, includes FRED macro feeds)
curl -s "https://btc-cycle-engine.vercel.app/api/state?view=summary"
curl -s "https://btc-cycle-engine.vercel.app/api/state?format=markdown&view=summary"
curl -s "https://btc-cycle-engine.vercel.app/api/state?section=onchain"
curl -s "https://btc-cycle-engine.vercel.app/api/state?weights=40,30,15,15"

# Local CLI (Node >= 20, zero dependencies, loads .env.local automatically)
node bin/btc-cycle.js --summary
node bin/btc-cycle.js --json --summary
node bin/btc-cycle.js --json --section models
node bin/btc-cycle.js --remote --json
```

### Reporting Rules for Operational Agents
- Always report `verdict.cycleRisk` (0–100) and `verdict.action` separately from `tactical.label` (`tactical.score`). Never merge them.
- Always check `feedHealth.failed` and `feedHealth.fallbacks`. If a feed is unavailable or on proxy fallback (e.g. `4y MA proxy` or missing `FRED_API_KEY`), state that explicitly — never invent missing numbers.
- For cron/alerting checks, use exit-code flags: `--max-risk <N>`, `--min-risk <N>`, or `--expect-action <ACTION>` (exits with code `2` when triggered).

## Architecture & Single Source of Truth

| Path | Role |
|---|---|
| `index.html`, `style.css`, `script.js` | Pure static frontend (zero build step, zero runtime deps). `script.js` also exports all pure scoring & indicator functions for Node. |
| `lib/engine.js` | Shared Node.js engine that imports pure functions from `script.js` and `api/onchain.js` to guarantee 100% mathematical parity across Web UI, Agent API, and CLI. |
| `api/state.js` | Unified Agent API (`GET /api/state`) with `view`, `format`, `section`, `weights`, and `fresh` query params. |
| `api/onchain.js` | CoinMetrics Community API fetcher + canonical MVRV Z-Score, NUPL, Puell Multiple, true Delta Cap (`Realized Cap − Average Cap`). |
| `api/fred.js` | Origin-restricted FRED proxy (`M2SL`, `WALCL`, `DFII10`) for browser clients. |
| `bin/btc-cycle.js` | Zero-dependency CLI (`npm run cli` / `btc-cycle`). |
| `llms.txt` | Machine-readable discovery index served at `/llms.txt`. |
| `skills/btc-cycle-engine/SKILL.md` | Hermes / Agent Skill definition. |
| `tests/*.test.js` | Built-in `node:test` suite (DOM ID integrity, scoring math, API handlers, CLI/engine tests). |

## Invariants (Do Not Break)

1. **Zero build step & zero runtime npm dependencies**: Keep `package.json` dependency-free and `script.js` runnable directly in both browser and Node.js (`>= 20`).
2. **Single source of truth for math**: All indicator formulas and risk curves live in `script.js` (and `computeOnChainMetrics` in `api/onchain.js`). Never duplicate scoring curves in `lib/engine.js` or `api/state.js`.
3. **Tactical isolation**: Short-term tactical indicators must never feed into `calcCycleRisk()`.
4. **DOM & XSS safety**: Every `$('id')` in `script.js` must exist in `index.html` (enforced by `tests/dashboard.test.js`), and any dynamic HTML must escape values with `escapeHtml()`.
5. **Security headers & CORS**: Keep `api/fred.js` origin-restricted (protects `FRED_API_KEY`); `/api/state` and `/api/onchain` are intentionally public read-only endpoints.

## Verification Before Finishing Any Edit

```bash
npm run lint
npm test
```

Both commands run in CI (`.github/workflows/ci.yml`) on Node 22.
