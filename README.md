# BTC Signal Dashboard

**Multi-Indicator Engine** — real-time Bitcoin signal dashboard with 11 indicators, chart pattern detection, and smart alerts.

## Features

- **11 Custom Indicators** — Adaptive EFV, Harmonic, Boiling Point, Confluence, Market Momentum, UV-OV, RSI, Pi Cycle, NUPL, MVRV Z-Score, Fear & Greed
- **Weighted Composite Signal** — Configurable indicator weights with BUY/SELL/HOLD output
- **24 Chart Patterns** — Auto-detect Double Top/Bottom, Head & Shoulders, Flags, Pennants, Triangles, Engulfing patterns, and more
- **Multi-Timeframe** — 7D / 30D / 90D / 1Y consensus across all indicators
- **TradingView Chart** — Embedded real-time BTC/USD chart from Binance
- **Support & Resistance** — Auto-clustered levels from price action
- **Pattern Performance** — Historical accuracy tracking by pattern type
- **Smart Alerts** — Browser notifications when detected patterns match your criteria
- **Signal History** — Timestamped record with full indicator breakdown
- **Keyboard Shortcuts** — R=Refresh, 1-4=Timeframes, F=Fullscreen, ?=Help
- **System-Aware Theme** — Dark / Light / System with one-click toggle and localStorage persistence

## Tech Stack

- Pure HTML/CSS/JavaScript — zero dependencies, zero build step
- CORS-friendly public APIs: Binance, CoinPaprika, Mempool.space, Alternative.me
- Embedded TradingView chart via official widget
- localStorage for persistence (weights, history, alerts, watched patterns)

## Quick Start

```bash
# Open directly in browser
open index.html

# Or serve locally
python3 -m http.server 8080
# → http://localhost:8080
```

## Deployment

Deploys instantly to any static host:

```bash
# Vercel (auto-deploy from GitHub)
git push origin master

# Or manually
vercel --prod

# GitHub Pages
git push origin main
```

## API Sources

| Data | Source |
|------|--------|
| OHLCV candles | Binance API |
| Price / Market Cap / Dominance | CoinPaprika |
| Hash Rate / Mempool | Mempool.space |
| Fear & Greed Index | Alternative.me |
| TradingView Chart | TradingView Widget |

## License

MIT
