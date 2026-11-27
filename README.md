# BTC 4-Year Cycle Dashboard

A unified decision space for buying and selling Bitcoin across the **4-year market cycle**, combining on-chain valuation, long-term price models, halving/mining dynamics, and macro liquidity into a single **0–100 Cycle Risk / Heat** verdict — with a separate **Tactical / Entry Timing** layer that never pollutes the macro cycle score.

## Cycle Risk Engine (0–100)

| Score | Verdict | Zone Meaning |
|---|---|---|
| `0–20` | **STRONG BUY** | Generational Accumulation Zone |
| `20–40` | **ACCUMULATE** | DCA Value Zone |
| `40–65` | **HOLD** | Mid-Cycle · Stay Positioned |
| `65–80` | **SCALE OUT** | Take Profit Gradually |
| `80–100` | **STRONG SELL** | Cycle Top Danger Zone |

### 4 Weighted Categories (Customizable Live)
1. **On-Chain Valuation (`35%`)**: Canonical MVRV Z-Score, NUPL, Puell Multiple, Delta Cap (via CoinMetrics `/api/onchain`, with 4-year MA proxy fallback).
2. **Cycle Price Models (`30%`)**: 200-Week MA & Multiple, Pi Cycle Top/Bottom (`111D` vs `350D × 2`), 2-Year MA Multiplier (`2Y` vs `2Y × 5`), Mayer Multiple (`Price / 200D SMA`), BTC Power Law Corridor, ATH Drawdown.
3. **Halving & Mining (`20%`)**: 4-Year Halving Cycle (`0–45w` Early, `45–85w` Profit, `85–140w` Distribution/Bear, `140–208w` DCA), Hash Ribbons (`30D` vs `60D` hashrate SMA), Difficulty Adjustment.
4. **Macro Liquidity (`15%`)**: 10Y Real Yield (`DFII10`), M2 Money Supply YoY (`M2SL`), Fed Balance Sheet 4-Week Δ (`WALCL`), and US Dollar Index (`DXY`).

### Separate Tactical / Entry Timing
Short-term signals (Fear & Greed Index, Binance Perpetual Funding Rate, Long/Short Ratio, Taker Buy/Sell Ratio, Open Interest, Daily/Weekly RSI + Divergence, BTC & USDT Dominance, Mempool) are aggregated into an independent `BULLISH / NEUTRAL / BEARISH` timing badge.

## Tech Stack & API Sources

- **Frontend**: Pure HTML/CSS/JS — zero dependencies, zero build step, Dark/Light/System theme support.
- **Serverless APIs (Vercel)**:
  - `/api/onchain` — CoinMetrics Community API (`CapMVRVCur`, `CapMrktCurUSD`, `SplyCur`, `IssTotUSD`, `TxTfrCnt`)
  - `/api/fred` — FRED Macro Proxy (`M2SL`, `WALCL`, `DFII10`)
- **Direct Public APIs**: Binance Spot & Futures, Mempool.space, CoinPaprika, Alternative.me, Open ER-API, Blockchain.info, TradingView Weekly Widget.

## Environment Variables & Deployment

Set `FRED_API_KEY` in your Vercel project settings for `/api/fred`:

```bash
# Local static preview (live public feeds work; /api/* requires Vercel CLI)
python3 -m http.server 8080
# or with serverless functions:
vercel dev
```

## Keyboard Shortcuts

- `R` — Force full refresh (bypasses 15-minute slow-data cache)
- `F` — Toggle chart fullscreen
- `?` — Open shortcuts dialog
- `Esc` — Close dialog
