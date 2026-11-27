---
name: btc-cycle-engine
description: Query the BTC 4-Year Cycle Engine (0–100 Cycle Risk, Verdict, On-Chain MVRV/NUPL/Puell/Delta Cap, Cycle Price Models, Halving & Mining, Macro Liquidity, and separate Tactical Entry Timing) via the live Agent API or local CLI. Use whenever the user asks about Bitcoin cycle status, whether to buy/DCA/hold/scale out/sell BTC, on-chain valuation, 200W MA, Pi Cycle, Hash Ribbons, or macro liquidity for BTC.
---

# BTC 4-Year Cycle Engine

Use this skill to read the exact same live Bitcoin 4-year cycle dashboard data that the user sees at `https://btc-cycle-engine.vercel.app`.

## Quick Commands

### 1. Fast Remote Agent API (preferred — cached 60s at edge, includes FRED macro)

```bash
# Compact JSON summary (best for reasoning & token efficiency)
curl -s "https://btc-cycle-engine.vercel.app/api/state?view=summary"

# Full JSON snapshot (every indicator, threshold, and sub-metric)
curl -s "https://btc-cycle-engine.vercel.app/api/state"

# Ready-to-read Markdown briefing
curl -s "https://btc-cycle-engine.vercel.app/api/state?format=markdown&view=summary"

# Single section: verdict | onchain | models | halving | macro | tactical | health
curl -s "https://btc-cycle-engine.vercel.app/api/state?section=onchain"

# Custom category weights (onchain,cycleModels,halvingMining,macro; 0-50 each)
curl -s "https://btc-cycle-engine.vercel.app/api/state?view=summary&weights=40,30,15,15"

# Bypass 60s edge cache when fresh data is explicitly requested
curl -s "https://btc-cycle-engine.vercel.app/api/state?view=summary&fresh=1"
```

### 2. Local CLI (fallback if remote is unreachable or for local repo runs)

```bash
node "/home/akaki/Desktop/BTC Dashboard/bin/btc-cycle.js" --summary
node "/home/akaki/Desktop/BTC Dashboard/bin/btc-cycle.js" --json --summary
node "/home/akaki/Desktop/BTC Dashboard/bin/btc-cycle.js" --json --section onchain
node "/home/akaki/Desktop/BTC Dashboard/bin/btc-cycle.js" --remote --json
```

Alerting / cron threshold checks (exit code `2` when triggered):
```bash
node "/home/akaki/Desktop/BTC Dashboard/bin/btc-cycle.js" --remote --max-risk 65
node "/home/akaki/Desktop/BTC Dashboard/bin/btc-cycle.js" --remote --expect-action ACCUMULATE
```

## Interpreting the Output

### 4-Year Cycle Verdict (`verdict.cycleRisk`, 0–100)
| Score | Action | Zone |
|---|---|---|
| `0–20` | `STRONG BUY` | Generational Accumulation Zone |
| `20–40` | `ACCUMULATE` | DCA Value Zone |
| `40–65` | `HOLD` | Mid-Cycle · Stay Positioned |
| `65–80` | `SCALE OUT` | Take Profit Gradually |
| `80–100` | `STRONG SELL` | Cycle Top Danger Zone |

Default category weights:
- **On-Chain Valuation (`35%`)**: MVRV Z-Score, NUPL, Puell Multiple, Delta Cap (`Realized Cap − Average Cap`)
- **Cycle Price Models (`30%`)**: 200W MA Multiple, Pi Cycle, 2Y MA Multiplier, Mayer Multiple, Power Law, ATH Drawdown
- **Halving & Mining (`20%`)**: Halving Cycle week/zone, Hash Ribbons (`30D` vs `60D`), Difficulty Adjustment
- **Macro Liquidity (`15%`)**: 10Y Real Yield (`DFII10`), M2 YoY (`M2SL`), Fed Balance Sheet 4w Δ (`WALCL`), DXY

### Tactical Entry Timing (`tactical.score`, 0–100)
- `>= 60`: `BULLISH`
- `41–59`: `NEUTRAL`
- `<= 40`: `BEARISH`
- Strictly **separate** from the 4-Year Cycle Risk score — short-term sentiment/leverage/RSI timing only.

## Daily Cron Report
- Cron job `BTC Cycle Engine Daily` (id 83843b249d6e) runs daily 11:40 +04, delivers to Telegram, no-agent.
- Script: `/home/akaki/.hermes/scripts/btc-cycle-daily.py` (cron venv python, stdlib only). Fetches `view=summary&fresh=1`, renders Georgian report: verdict+tactical with 24h deltas, categories, key metrics, 30-day ASCII sparklines, auto signal thresholds (risk ≥65/≤20, F&G ≤10/≥80, verdict change, Hash Ribbons change, tactical 60/40 crosses), one-line auto summary.
- History: `~/.hermes/scripts/data/btc-cycle-history.json` (90 days max, same-day replace). Old `btc-cycle-last.json` is auto-migrated on first run.

## Rules

1. **Always distinguish** the macro **4-Year Cycle Verdict** (`verdict.action`, `verdict.cycleRisk/100`) from **Tactical Entry Timing** (`tactical.label`, `tactical.score/100`).
2. **Always check `feedHealth`**: if `feedHealth.failed` or `feedHealth.fallbacks` is non-empty, mention which feeds are degraded or on proxy fallback. Never fabricate missing numbers.
3. **Use `view=summary` first** to keep context tight; fetch full JSON or `--section <name>` only when the user asks for deep indicator breakdowns.
4. **Never scrape `index.html`** — the UI renders client-side; `/api/state` and `bin/btc-cycle.js` run the exact same scoring engine as the browser.
