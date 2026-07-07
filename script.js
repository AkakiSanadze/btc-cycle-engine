// ===== CONFIG =====
const API = {
  PRICE: 'https://api.coinpaprika.com/v1/tickers/btc-bitcoin',
  GLOBAL: 'https://api.coinpaprika.com/v1/global',
  BINANCE_KLINES: 'https://api.binance.com/api/v3/klines',
  HASH_RATE: 'https://mempool.space/api/v1/mining/hashrate/3d',
  HASH_RATE_3M: 'https://mempool.space/api/v1/mining/hashrate/3m',
  USDT: 'https://api.coinpaprika.com/v1/tickers/usdt-tether',
  FOREX: 'https://open.er-api.com/v6/latest/USD',
  FRED: (series) => `/api/fred?series=${series}`,
  ONCHAIN: '/api/onchain',
  MEMPOOL: 'https://mempool.space/api/mempool',
  CHAIN_STATS: 'https://api.blockchain.info/stats',
  FEAR_GREED: 'https://api.alternative.me/fng/?limit=10',
  DIFFICULTY: 'https://mempool.space/api/v1/mining/hashrate/3m',
  TWITTER: 'https://api.coinpaprika.com/v1/coins/btc-bitcoin/twitter',
  FUNDING_RATE: 'https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT',
  OPEN_INTEREST: 'https://fapi.binance.com/fapi/v1/openInterest?symbol=BTCUSDT',
  LS_RATIO: 'https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=1h&limit=1',
  TAKER_BS: 'https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=BTCUSDT&period=1h&limit=1',
};

function binanceIntervalForDays(days) {
  if (days <= 1) return { interval: '5m', limit: 288 };
  if (days <= 7) return { interval: '1h', limit: days * 24 };
  return { interval: '1d', limit: days };
}

const HALVINGS = [
  { date: new Date('2012-11-28'), label: '1st Halving' },
  { date: new Date('2016-07-09'), label: '2nd Halving' },
  { date: new Date('2020-05-11'), label: '3rd Halving' },
  { date: new Date('2024-04-20'), label: '4th Halving' },
];
const HALVING_INTERVAL_DAYS = 1461;
 const DEFAULT_WEIGHTS = {
  taGroup: 16,  // optimized: was 24 → reduced (TA noisier than expected)
  boiling: 18, momentum: 18, uvov: 6,  // momentum up, uvov down
  halving: 22,  // optimized: was 18 → increased (4yr cycle most reliable)
  fearGreed: 4, rsi: 4,  // both reduced (noisy)
  onchainCycle: 20, difficulty: 6, txCount: 8, twitter: 4,
};
const TF_OPTIONS = ['7', '30', '90', '180', '365'];
let priceChart = null, autoRefreshTimer = null;
let lastSignalAction = null;
let currentTimeframe = '30';

function $(id) { return document.getElementById(id); }
function qs(s) { return document.querySelector(s); }

function fmtPrice(v) {
  if (v == null) return '—';
  return '$' + Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtHash(v) {
  if (!v) return '—';
  const h = Number(v);
  if (h > 1e9) return (h / 1e9).toFixed(1) + ' EH/s';
  if (h > 1e6) return (h / 1e6).toFixed(1) + ' PH/s';
  return h.toFixed(0) + ' GH/s';
}
function fmtTime(ts) { return new Date(ts).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }); }
function clamp(v, mn, mx) { return Math.max(mn, Math.min(mx, v)); }
function sum(arr) { if (!arr || !arr.length) return 0; return arr.reduce((a, b) => a + b, 0); }
function avg(arr) { if (!arr || !arr.length) return 0; return sum(arr) / arr.length; }
function stdDev(arr) {
  if (arr.length < 2) return 0;
  const m = avg(arr);
  return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / arr.length);
}
function round(v) { return Math.round(v); }

// ===== THEME MANAGER =====
const THEME_STORAGE_KEY = 'btc_theme';
function resolveSystemTheme() {
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}
function getStoredTheme() {
  try { return localStorage.getItem(THEME_STORAGE_KEY); } catch { return null; }
}
function getCurrentTheme() {
  const saved = getStoredTheme();
  if (saved === 'light' || saved === 'dark') return saved;
  return resolveSystemTheme();
}
function setTheme(mode) {
  try {
    if (mode === 'system') {
      localStorage.removeItem(THEME_STORAGE_KEY);
      const sys = resolveSystemTheme();
      document.documentElement.setAttribute('data-theme', sys);
    } else {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
      document.documentElement.setAttribute('data-theme', mode);
    }
  } catch (e) { /* ignore private mode errors */ }
  updateThemeButtons(mode);
  window.dispatchEvent(new CustomEvent('themechange', { detail: { mode: mode === 'system' ? resolveSystemTheme() : mode } }));
}
function updateThemeButtons(activeMode) {
  const saved = getStoredTheme();
  const mode = activeMode || saved || 'system';
  document.querySelectorAll('.theme-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.theme === mode);
  });
}
function initThemeSwitcher() {
  const saved = getStoredTheme();
  updateThemeButtons(saved || 'system');
  document.getElementById('themeSwitcher')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.theme-btn');
    if (btn) setTheme(btn.dataset.theme);
  });
  const mq = window.matchMedia('(prefers-color-scheme: light)');
  if (mq.addEventListener) {
    mq.addEventListener('change', () => { if (!getStoredTheme()) setTheme('system'); });
  } else if (mq.addListener) {
    mq.addListener(() => { if (!getStoredTheme()) setTheme('system'); });
  }
}
function getCssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// ===== SMA / EMA / RSI / STOCH / CCI (close-only) =====
function calcSMA(data, p) {
  if (data.length < p) return null;
  return avg(data.slice(data.length - p));
}
function calcEMA(data, p) {
  if (data.length < p + 1) return null;
  const k = 2 / (p + 1);
  let e = avg(data.slice(0, p));
  for (let i = p; i < data.length; i++) e = data[i] * k + e * (1 - k);
  return e;
}
function calcRSI(data, p) {
  if (data.length < p + 1) return null;
  let g = 0, l = 0;
  for (let i = 1; i <= p; i++) { const d = data[i] - data[i - 1]; if (d >= 0) g += d; else l -= d; }
  let aG = g / p, aL = l / p;
  for (let i = p + 1; i < data.length; i++) {
    const d = data[i] - data[i - 1];
    if (d >= 0) { aG = (aG * (p - 1) + d) / p; aL = (aL * (p - 1)) / p; }
    else { aG = (aG * (p - 1)) / p; aL = (aL * (p - 1) - d) / p; }
  }
  if (aL === 0) return 100;
  return 100 - (100 / (1 + aG / aL));
}
function calcStoch(data, p) {
  if (data.length < p) return null;
  const sl = data.slice(data.length - p);
  const lo = Math.min(...sl), hi = Math.max(...sl);
  if (hi === lo) return 50;
  return ((data[data.length - 1] - lo) / (hi - lo)) * 100;
}
function calcCCI(data, p) {
  if (data.length < p) return null;
  const sl = data.slice(data.length - p), m = avg(sl);
  const md = sl.reduce((s, v) => s + Math.abs(v - m), 0) / p;
  if (md === 0) return 0;
  return (data[data.length - 1] - m) / (0.015 * md);
}
function calcATR(prices, p) {
  if (prices.length < p + 1) return null;
  const ch = [];
  for (let i = 1; i <= p; i++) ch.push(Math.abs(prices[prices.length - i] - prices[prices.length - i - 1]));
  return avg(ch);
}
function calcROC(data, p) {
  if (data.length < p + 1) return null;
  return ((data[data.length - 1] - data[data.length - 1 - p]) / data[data.length - 1 - p]) * 100;
}
function calcMACD(prices, fast, slow, signal) {
  if (prices.length < slow + signal) return null;
  const fe = calcEMA(prices, fast);
  const se = calcEMA(prices, slow);
  if (fe == null || se == null) return null;
  const macdLine = [];
  for (let i = slow; i < prices.length; i++) {
    const f = calcEMA(prices.slice(0, i + 1), fast);
    const s = calcEMA(prices.slice(0, i + 1), slow);
    if (f != null && s != null) macdLine.push(f - s);
  }
  const sig = macdLine.length >= signal ? calcEMA(macdLine, signal) : null;
  return { macd: fe - se, signal: sig, histogram: sig != null ? (fe - se) - sig : null };
}

// ===== 1. ADAPTIVE EFV =====
function calcAdaptiveEFV(prices) {
  const len = 21;
  if (prices.length < len + 1) return { value: 50, signal: 'neutral' };
  const energy = calcRSI(prices, len) || 50;
  const ch = [];
  for (let i = 1; i < prices.length; i++) ch.push(Math.abs(prices[i] - prices[i - 1]));
  const fs = ch.slice(ch.length - len);
  const mnF = Math.min(...fs), mxF = Math.max(...fs);
  const normFreq = mxF !== mnF ? ((ch[ch.length - 1] - mnF) / (mxF - mnF)) * 100 : 50;
  const vib = calcStoch(prices, len) || 50;
  const atr = calcATR(prices, len);
  const vol = atr ? (atr / prices[prices.length - 1]) * 100 : 1;
  const wE = clamp(0.5 + (vol - 2) / 16, 0.3, 0.7);
  const wF = (1 - wE) / 2;
  const v = (wE * energy) + (wF * normFreq) + (wF * vib);
  return { value: clamp(v, 0, 100), signal: v < 35 ? 'bullish' : v > 65 ? 'bearish' : 'neutral' };
}

// ===== 2. FRACTAL HARMONIC =====
function calcFractalHarmonic(prices) {
  const fast = 5, slow = 20, sigLen = 9, rsiLen = 14, cciLen = 20;
  if (prices.length < slow + sigLen + 5) return { value: 50, signal: 'neutral' };
  const macd = calcMACD(prices, fast, slow, sigLen);
  const rsi = calcRSI(prices, rsiLen) || 50;
  const cci = calcCCI(prices, cciLen) || 0;
  const hi = Math.max(...prices.slice(-20)), lo = Math.min(...prices.slice(-20));
  const fd = hi !== lo ? ((prices[prices.length - 1] - lo) / (hi - lo)) * 100 : 50;
  const macdNorm = macd && macd.signal != null ? clamp((macd.macd - macd.signal) * 100 + 50, 0, 100) : 50;
  const cciNorm = clamp((cci + 100) / 2, 0, 100);
  const v = (macdNorm * 0.3) + (rsi * 0.25) + (cciNorm * 0.25) + (fd * 0.2);
  return { value: clamp(v, 0, 100), signal: v < 35 ? 'bullish' : v > 65 ? 'bearish' : 'neutral' };
}

// ===== 3. BOILING POINT =====
function calcBoilingPoint(prices, volumes) {
  if (prices.length < 50 || !volumes || volumes.length < 20) return { value: 50, signal: 'neutral' };
  const ema14 = calcEMA(prices, 14) || prices[prices.length - 1];
  const priceTrend = ((prices[prices.length - 1] - ema14) / ema14) * 100;
  const volRsi = calcRSI(volumes, 14) || 50;
  const volChange = volumes.length > 20 ? ((volumes[volumes.length - 1] - volumes[volumes.length - 21]) / volumes[volumes.length - 21]) * 100 : 0;
  const ema50 = calcEMA(prices, 50) || prices[prices.length - 1];
  const marketTrend = ((prices[prices.length - 1] - ema50) / ema50) * 100;
  let accDays = 0;
  const start = Math.max(0, prices.length - 60);
  for (let i = start; i < prices.length; i++) {
    const sp = prices.slice(0, i + 1), sv = volumes.slice(0, i + 1);
    if (sp.length < 15 || sv.length < 15) continue;
    const vm = calcRSI(sv, 14) || 0;
    const pt = sp[sp.length - 1] - (calcSMA(sp, 14) || sp[sp.length - 1]);
    if (vm > 50 && pt > 0) accDays++; else accDays = Math.max(0, accDays - 1);
  }
  const aN = Math.min(accDays / 240, 1) * 30;
  const vC = ((volRsi / 100 + Math.min(Math.abs(volChange), 100) / 100) / 2) * 25;
  const pC = (Math.min(Math.abs(priceTrend), 100) / 100) * (priceTrend > 0 ? 25 : 10);
  const mC = (Math.min(Math.abs(marketTrend), 100) / 100) * 20;
  const bp = Math.min(100, aN + vC + pC + mC);
  return { value: bp, signal: bp < 35 ? 'bullish' : bp > 65 ? 'bearish' : 'neutral' };
}

// ===== 4. CONFLUENCE =====
function calcConfluence(prices) {
  if (prices.length < 26) return { value: 50, signal: 'neutral' };
  const rsi = calcRSI(prices, 14) || 50;
  const macd = calcMACD(prices, 12, 26, 9);
  const macdNorm = macd && macd.signal != null ? clamp((macd.macd - macd.signal) / prices[prices.length - 1] * 1000 + 50, 0, 100) : 50;
  const stoch = calcStoch(prices, 14) || 50;
  const stochRsi = calcRSI(prices, 14) || 50; // StochRSI ≈ RSI acting as itself
  const cci = calcCCI(prices, 20) || 0;
  const dmiNorm = clamp((cci + 100) / 2, 0, 100);
  const sa = [];
  for (let i = 13; i < prices.length; i++) { const s = calcStoch(prices.slice(0, i + 1), 14); if (s != null) sa.push(s); }
  const kV = sa.length >= 9 ? avg(sa.slice(sa.length - 9)) : 50;
  const dV = sa.length >= 12 ? avg(sa.slice(sa.length - 3)) : 50;
  const jV = 3 * kV - 2 * dV;
  const kdjNorm = clamp((jV + 100) / 2, 0, 100);
  const w = [0.15, 0.15, 0.15, 0.15, 0.15, 0.15, 0.10];
  const combined = (rsi * w[0] + macdNorm * w[1] + stoch * w[2] + stochRsi * w[3] + dmiNorm * w[4] + kdjNorm * w[5] + 50 * w[6]) / sum(w);
  return { value: clamp(combined, 0, 100), signal: combined < 30 ? 'bullish' : combined > 70 ? 'bearish' : 'neutral' };
}

// ===== 5. MARKET MOMENTUM =====
function calcMarketMomentum(prices, globalData) {
  if (!globalData || prices.length < 30) return { value: 50, signal: 'neutral' };
  const mc = globalData.data.total_market_cap.usd;
  const dom = globalData.data.market_cap_percentage.btc;
  const vol = globalData.data.total_volume.usd;
  const mcN = Math.min(mc / 1e13, 1) * 40;
  const dN = (dom / 100) * 30;
  const vN = Math.min(vol / mc * 100, 1) * 30;
  const v = mcN + dN + vN;
  return { value: clamp(v, 0, 100), signal: v < 35 ? 'bearish' : v > 65 ? 'bullish' : 'neutral' };
}

// ===== 6. UV-OV =====
function calcUVOV(prices) {
  const sma = calcSMA(prices, 20);
  if (!sma) return { value: 50, signal: 'neutral', raw: 0 };
  const uv = 100 * (prices[prices.length - 1] - sma) / sma;
  return { value: clamp(uv + 100, 0, 100), signal: uv > 50 ? 'bearish' : uv < -50 ? 'bullish' : uv > 20 ? 'neutral' : uv < -20 ? 'bullish' : 'neutral', raw: uv };
}

// ===== 7. FEAR & GREED =====
function calcFearGreed(fngData) {
  if (!fngData || !fngData.data || !fngData.data.length) return { value: 50, signal: 'neutral', classification: 'Neutral' };
  const latest = parseInt(fngData.data[0].value, 10);
  const vals = fngData.data.map(d => parseInt(d.value, 10));
  const trend = vals.length > 1 ? vals[0] - vals[vals.length - 1] : 0;
  const classification = fngData.data[0].value_classification;
  let signal = 'neutral';
  if (latest < 30) signal = 'bullish'; // extreme fear → buy
  else if (latest > 70) signal = 'bearish'; // extreme greed → sell
  else if (latest < 40) signal = 'bullish';
  else if (latest > 60) signal = 'bearish';
  return { value: latest, signal, classification, trend };
}

// ===== 8. PI CYCLE TOP/BOTTOM =====
function calcPiCycle(prices) {
  if (prices.length < 350) return { value: 50, signal: 'neutral', ratio: 0, above: false, below: false, distFromMultiplier: 0 };
  const sma111 = calcSMA(prices, 111);
  const sma350 = calcSMA(prices, 350);
  if (!sma111 || !sma350) return { value: 50, signal: 'neutral', ratio: 0, above: false, below: false, distFromMultiplier: 0 };
  const multiplierLine = sma350 * 2;
  const ratio = sma111 / multiplierLine;
  let signal = 'neutral';
  if (sma111 >= multiplierLine) signal = 'bearish'; // pi cycle top signal
  else if (sma111 < sma350) signal = 'bullish'; // deep below → accumulation
  const distFromMultiplier = multiplierLine > 0 ? ((sma111 - multiplierLine) / multiplierLine) * 100 : 0;
  return { value: clamp(ratio * 50, 0, 100), signal, ratio, above: sma111 >= multiplierLine, distFromMultiplier };
}

// ===== 9. HALVING CYCLE (dynamic zone framework) =====
// Historical cycle peaks: 2012→52w, 2016→74w, 2020→80w (stretching trend)
const HALVING_ZONES = {
  PROFIT_START_WEEK: 45,   // 🟢 Profit-taking zone starts (post-accumulation rally)
  PROFIT_END_WEEK:   85,   // 🔴 "Last Call" — exit before bear (historical peaks: 52-80w)
  DCA_START_WEEK:   140,   // 🟡 Optimal DCA / accumulation zone — historically near cycle bottom
  CYCLE_TOTAL_WEEKS: 208,  // 4 years = ~208 weeks
};
function calcHalvingCycle() {
  const now = new Date();
  const last = HALVINGS[HALVINGS.length - 1];
  const daysSince = Math.floor((now - last.date) / (1000 * 60 * 60 * 24));
  const weeksSince = Math.floor(daysSince / 7);
  const daysSinceLastHalving = daysSince;
  const weeksSinceLastHalving = weeksSince;

  const next = new Date(last.date.getTime() + HALVING_INTERVAL_DAYS * 24 * 60 * 60 * 1000);
  const totalWeeks = HALVING_ZONES.CYCLE_TOTAL_WEEKS;

  // Determine zone
  let zone, zoneClass, signal;
  const w = weeksSince;
  if (w < HALVING_ZONES.PROFIT_START_WEEK) {
    zone = 'Early Cycle'; zoneClass = 'zone-early'; signal = 'bullish';
  } else if (w < HALVING_ZONES.PROFIT_END_WEEK) {
    zone = 'Profit Zone'; zoneClass = 'zone-profit'; signal = 'neutral';
  } else if (w < HALVING_ZONES.DCA_START_WEEK) {
    zone = 'Distribution'; zoneClass = 'zone-distribution'; signal = 'bearish';
  } else {
    zone = 'DCA Accumulation'; zoneClass = 'zone-dca'; signal = 'bullish';
  }

  // Distance to next zone milestone
  let distanceLabel = '';
  if (w < HALVING_ZONES.PROFIT_START_WEEK) {
    const wks = HALVING_ZONES.PROFIT_START_WEEK - w;
    distanceLabel = `Profit starts in ${wks}wk`;
  } else if (w < HALVING_ZONES.PROFIT_END_WEEK) {
    const wks = HALVING_ZONES.PROFIT_END_WEEK - w;
    distanceLabel = `Profit ends in ${wks}wk`;
  } else if (w < HALVING_ZONES.DCA_START_WEEK) {
    const wks = HALVING_ZONES.DCA_START_WEEK - w;
    distanceLabel = `DCA in ${wks}wk`;
  } else {
    distanceLabel = `DCA zone · wk ${w}`;
  }

  // Position on timeline (0-100%)
  const positionPct = Math.min(100, (w / totalWeeks) * 100);

  return {
    daysSince: daysSinceLastHalving,
    weeksSince: weeksSinceLastHalving,
    zone,
    zoneClass,
    signal,
    distanceLabel,
    positionPct,
    nextHalving: next,
    lastHalvingDate: last.date,
    profitStartWeek: HALVING_ZONES.PROFIT_START_WEEK,
    profitEndWeek: HALVING_ZONES.PROFIT_END_WEEK,
    dcaStartWeek: HALVING_ZONES.DCA_START_WEEK,
    totalWeeks,
  };
}

// ===== 10. DIVERGENCE DETECTION =====
function calcDivergence(prices) {
  if (prices.length < 40) return { bullish: false, bearish: false, strength: 0 };
  const rsi = [];
  for (let i = 14; i < prices.length; i++) {
    const r = calcRSI(prices.slice(0, i + 1), 14);
    rsi.push(r != null ? r : 50);
  }
  const lookback = 20;
  const lastN = prices.slice(-lookback);
  const lastRsi = rsi.slice(-lookback);
  // Find local minima / maxima
  let bullDiv = false, bearDiv = false;
  let priceLow1 = -1, priceLow2 = -1, rsiLow1 = -1, rsiLow2 = -1;
  let priceHigh1 = -1, priceHigh2 = -1, rsiHigh1 = -1, rsiHigh2 = -1;
  for (let i = 2; i < lookback - 2; i++) {
    if (lastN[i] < lastN[i - 1] && lastN[i] < lastN[i + 1]) {
      priceLow2 = priceLow1; priceLow1 = lastN[i];
      rsiLow2 = rsiLow1; rsiLow1 = lastRsi[i];
    }
    if (lastN[i] > lastN[i - 1] && lastN[i] > lastN[i + 1]) {
      priceHigh2 = priceHigh1; priceHigh1 = lastN[i];
      rsiHigh2 = rsiHigh1; rsiHigh1 = lastRsi[i];
    }
  }
  if (priceLow1 > 0 && priceLow2 > 0 && rsiLow1 > 0 && rsiLow2 > 0) {
    if (priceLow1 < priceLow2 && rsiLow1 > rsiLow2) bullDiv = true; // price lower low, RSI higher low
  }
  if (priceHigh1 > 0 && priceHigh2 > 0 && rsiHigh1 > 0 && rsiHigh2 > 0) {
    if (priceHigh1 > priceHigh2 && rsiHigh1 < rsiHigh2) bearDiv = true; // price higher high, RSI lower high
  }
  let strength = 0;
  if (bullDiv) strength = 25; else if (bearDiv) strength = -25;
  return { bullish: bullDiv, bearish: bearDiv, strength };
}

// ===== RSI (standalone for recommendation) =====
function calcRSIValue(prices) {
  return calcRSI(prices, 14) || 50;
}

// ===== NUPL (4-year MA realized price proxy) =====
// Real NUPL = (MktCap - RealizedCap) / MktCap ≈ (Price - RealizedPrice) / Price
// 4-year MA (1460d) is a well-established proxy for realized price (average acquisition cost)
function calcNUPL(dailyPrices) {
  const MA_LEN = 1460;
  if (!dailyPrices || dailyPrices.length < 365) return { value: 0, signal: 'neutral', realizedPrice: 0, hasData: false };
  const cur = dailyPrices[dailyPrices.length - 1];
  // Use 4yr MA if available, fallback to 365d
  const useLen = dailyPrices.length >= MA_LEN ? MA_LEN : 365;
  const realizedPrice = calcSMA(dailyPrices, useLen);
  if (!realizedPrice) return { value: 0, signal: 'neutral', realizedPrice: 0, hasData: false };
  const nupl = (cur - realizedPrice) / cur; // range: ~-0.3 to ~0.75
  // Historical NUPL zones: <0=capitulation(bottom), 0-0.25=hope, 0.25-0.5=belief, >0.5=euphoria(top)
  let signal = 'neutral';
  if (nupl > 0.45) signal = 'bearish';      // approaching euphoria → top territory
  else if (nupl < 0) signal = 'bullish';    // capitulation → bottom territory
  const label = nupl > 0.5 ? 'Euphoria' : nupl > 0.25 ? 'Belief' : nupl > 0 ? 'Hope' : 'Capitulation';
  return { value: nupl * 100, signal, realizedPrice, hasData: true, maLen: useLen, label };
}

// ===== MVRV Z-Score (4yr MA realized price proxy) =====
// Real MVRV = MktCap / RealizedCap ≈ Price / RealizedPrice
// Real MVRV Z-Score = (MktCap - RealizedCap) / StdDev(MktCap - RealizedCap, 365d)
function calcMVRVZScore(dailyPrices) {
  const MA_LEN = 1460;
  if (!dailyPrices || dailyPrices.length < 365) return { value: 0, signal: 'neutral', hasData: false };
  const useLen = dailyPrices.length >= MA_LEN ? MA_LEN : 365;
  // Compute MVRV ratio series for Z-Score
  const window = Math.min(dailyPrices.length, 365 + useLen);
  const slice = dailyPrices.slice(-window);
  const mvrvSeries = [];
  for (let i = useLen - 1; i < slice.length; i++) {
    const chunk = slice.slice(0, i + 1);
    const rp = calcSMA(chunk, useLen);
    if (rp && rp > 0) {
      const ratio = slice[i] / rp;
      const diff = slice[i] - rp;
      mvrvSeries.push({ ratio, diff });
    }
  }
  if (mvrvSeries.length < 30) {
    // Fallback: simple ratio
    const rp = calcSMA(dailyPrices, useLen);
    if (!rp || rp === 0) return { value: 0, signal: 'neutral', hasData: false };
    const ratio = dailyPrices[dailyPrices.length - 1] / rp;
    let signal = 'neutral';
    if (ratio > 2.5) signal = 'bearish';
    else if (ratio < 1) signal = 'bullish';
    return { value: ratio, signal, mvrv: ratio, hasData: true, maLen: useLen };
  }
  const diffs = mvrvSeries.map(m => m.diff);
  const sd = stdDev(diffs);
  if (sd === 0) return { value: 0, signal: 'neutral', hasData: false };
  const curDiff = mvrvSeries[mvrvSeries.length - 1].diff;
  const z = curDiff / sd;
  const mvrv = mvrvSeries[mvrvSeries.length - 1].ratio;
  // Historical: Z > 7 = cycle top, Z < 0 = cycle bottom
  let signal = 'neutral';
  if (z > 5) signal = 'bearish';
  else if (z < 0) signal = 'bullish';
  return { value: z, signal, mvrv, hasData: true, maLen: useLen };
}

// ===== PUELL MULTIPLE (miner revenue / 365d avg) =====
// Puell Multiple = daily miner issuance value / 365-day MA of daily miner issuance value
// Block reward × ~144 blocks/day × price = daily miner revenue (approximation, excludes fees)
function calcPuellMultiple(dailyCandles) {
  if (!dailyCandles || dailyCandles.length < 365) return { value: 0, signal: 'neutral', hasData: false };
  const BLOCKS_PER_DAY = 144;
  // Compute daily miner revenue for each candle
  const revenues = dailyCandles.map(c => {
    const date = new Date(c.t);
    const reward = getBlockReward(date);
    return reward * BLOCKS_PER_DAY * c.c; // issuance value in USD
  });
  const todayRevenue = revenues[revenues.length - 1];
  const avgRevenue = avg(revenues.slice(-365));
  if (avgRevenue === 0) return { value: 0, signal: 'neutral', hasData: false };
  const puell = todayRevenue / avgRevenue;
  // Historical: Puell > 4 = cycle top (sell), Puell < 0.5 = cycle bottom (buy)
  let signal = 'neutral';
  if (puell > 2.5) signal = 'bearish';
  else if (puell < 0.6) signal = 'bullish';
  return { value: puell, signal, todayRevenue, avgRevenue, hasData: true };
}

// ===== WEIGHT MANAGER =====
function getWeights() {
  try { return JSON.parse(localStorage.getItem('btc_weights')) || { ...DEFAULT_WEIGHTS }; }
  catch { return { ...DEFAULT_WEIGHTS }; }
}
function saveWeights(w) { localStorage.setItem('btc_weights', JSON.stringify(w)); }
function resetWeights() { localStorage.removeItem('btc_weights'); return { ...DEFAULT_WEIGHTS }; }

// ===== COMPOSITE RECOMMENDATION (weighted + strength-graded + correlation-grouped) =====
function calcRecommendation(indicators, weights) {
  const w = weights || getWeights();
  let totalScore = 0, maxPossible = 0;

  // Strength-based add: contribution = weight × strength × direction
  // strength: 0 (weak signal) to 1 (strong signal), default 1
  const add = (name, signal, weight, strength = 1) => {
    const s = clamp(strength, 0, 1);
    maxPossible += weight;
    if (signal === 'bullish') totalScore += weight * s;
    else if (signal === 'bearish') totalScore -= weight * s;
    return { name, signal, weight, contribution: signal === 'bullish' ? weight * s : signal === 'bearish' ? -(weight * s) : 0, strength: s };
  };

  // Group add for correlated indicators: democratic vote + averaged strength
  // Prevents double-counting when N correlated indicators all say the same thing
  const addGroup = (name, members, groupWeight) => {
    maxPossible += groupWeight;
    const active = members.filter(m => m.signal !== 'neutral' && m.strength > 0);
    if (active.length === 0) {
      return { name, signal: 'neutral', weight: groupWeight, contribution: 0, members };
    }
    const bullCount = active.filter(m => m.signal === 'bullish').length;
    const bearCount = active.filter(m => m.signal === 'bearish').length;
    const avgStrength = active.reduce((s, m) => s + m.strength, 0) / active.length;
    let groupSignal = 'neutral';
    if (bullCount > bearCount) groupSignal = 'bullish';
    else if (bearCount > bullCount) groupSignal = 'bearish';
    const contribution = groupSignal === 'bullish' ? groupWeight * avgStrength : groupSignal === 'bearish' ? -(groupWeight * avgStrength) : 0;
    totalScore += contribution;
    return { name, signal: groupSignal, weight: groupWeight, contribution, members, avgStrength };
  };

  // Helper: strength from 0-100 value where 50 = neutral (farther from 50 = stronger)
  const sFromVal = (v, mid = 50) => clamp(Math.abs(v - mid) / mid, 0, 1);

  const factors = [];

  // === TA indicators (strength-graded) ===
  // Group correlated TA indicators (EFV + Harmonic + Confluence) to prevent RSI double-counting
  const taMembers = [
    { name: 'EFV', signal: indicators.efv.signal, strength: sFromVal(indicators.efv.value) },
    { name: 'Harmonic', signal: indicators.harmonic.signal, strength: sFromVal(indicators.harmonic.value) },
    { name: 'Confluence', signal: indicators.confluence.signal, strength: sFromVal(indicators.confluence.value) },
  ];
  factors.push(addGroup('① TA Confluence', taMembers, w.taGroup || 24));
  // Boiling Point and Momentum are independent — keep separate
  factors.push(add('③ Boiling Point', indicators.boiling.signal, w.boiling, sFromVal(indicators.boiling.value)));
  factors.push(add('⑤ Momentum', indicators.momentum.signal, w.momentum, sFromVal(indicators.momentum.value)));

  // UV-OV (strength from raw deviation)
  if (indicators.uvov.raw != null) {
    const uvStr = clamp(Math.abs(indicators.uvov.raw) / 100, 0, 1);
    if (indicators.uvov.raw < -50) factors.push(add('⑥ UV-OV', 'bullish', w.uvov, uvStr));
    else if (indicators.uvov.raw > 50) factors.push(add('⑥ UV-OV', 'bearish', w.uvov, uvStr));
    else factors.push(add('⑥ UV-OV', 'neutral', w.uvov));
  } else factors.push(add('⑥ UV-OV', 'neutral', w.uvov));

  // Halving (zone-based, steady signal)
  factors.push(add('⑦ Halving', indicators.halving.signal, w.halving, 0.8));

  // Fear & Greed (strength from distance to 50)
  factors.push(add('⑧ Fear & Greed', indicators.fearGreed.signal, w.fearGreed, sFromVal(indicators.fearGreed.value)));

  // RSI (strength from extremity)
  if (indicators.rsi != null) {
    const rsiStr = sFromVal(indicators.rsi);
    if (indicators.rsi < 35) factors.push(add('RSI', 'bullish', w.rsi, rsiStr));
    else if (indicators.rsi > 65) factors.push(add('RSI', 'bearish', w.rsi, rsiStr));
    else factors.push(add('RSI', 'neutral', w.rsi));
  }

  // Pi Cycle override (strong signal, strength from distance)
  if (indicators.piCycle.above) {
    const str = clamp(Math.abs(indicators.piCycle.distFromMultiplier) / 10, 0.5, 1);
    totalScore -= 30 * str; factors.push({ name: '⚠ PI CYCLE TOP', signal: 'bearish', weight: 30, contribution: -(30 * str), urgent: true, strength: str });
    maxPossible += 30;
  } else if (indicators.piCycle.ratio < 0.7) {
    totalScore += 20; factors.push({ name: 'Pi Cycle Accumulation', signal: 'bullish', weight: 20, contribution: 20, strength: 1 });
    maxPossible += 20;
  } else factors.push(add('Pi Cycle', indicators.piCycle.signal, 10, sFromVal(indicators.piCycle.value)));

  // Divergence (binary, strong override)
  if (indicators.divergence.bullish) {
    totalScore += 20; factors.push({ name: '⚡ Bullish Divergence', signal: 'bullish', weight: 20, contribution: 20, urgent: true, strength: 1 });
    maxPossible += 20;
  } else if (indicators.divergence.bearish) {
    totalScore -= 20; factors.push({ name: '⚡ Bearish Divergence', signal: 'bearish', weight: 20, contribution: -20, urgent: true, strength: 1 });
    maxPossible += 20;
  }

  // === On-Chain Cycle Group (NUPL + MVRV + Puell) — correlation-reduced ===
  // These 3 indicators all measure cycle position and are highly correlated.
  // Grouping prevents triple-counting: single weight, democratic vote, averaged strength.
  const onchainMembers = [];
  if (indicators.nupl && indicators.nupl.hasData) {
    const nVal = indicators.nupl.value; // 0-100 scale
    let str = 0;
    if (nVal < 0) str = clamp(Math.abs(nVal) / 50, 0, 1);
    else if (nVal > 45) str = clamp((nVal - 45) / 25, 0, 1);
    onchainMembers.push({ name: 'NUPL', signal: indicators.nupl.signal, strength: str });
  }
  if (indicators.mvrv && indicators.mvrv.hasData) {
    const z = indicators.mvrv.value; // z-score
    let str = 0;
    if (z < 0) str = clamp(Math.abs(z) / 5, 0, 1);
    else if (z > 5) str = clamp((z - 5) / 5, 0, 1);
    onchainMembers.push({ name: 'MVRV Z', signal: indicators.mvrv.signal, strength: str });
  }
  if (indicators.puellMultiple && indicators.puellMultiple.hasData) {
    const p = indicators.puellMultiple.value;
    let str = 0;
    if (p < 0.5) str = clamp((0.5 - p) / 0.5, 0, 1);
    else if (p > 4) str = clamp((p - 4) / 4, 0, 1);
    onchainMembers.push({ name: 'Puell', signal: indicators.puellMultiple.signal, strength: str });
  }
  if (onchainMembers.length > 0) {
    factors.push(addGroup('⑨ On-Chain Cycle', onchainMembers, w.onchainCycle || 20));
  }

  // Hash Ribbons (binary miner capitulation — keep override logic)
  if (indicators.hashRibbons && indicators.hashRibbons.hasData) {
    const hrWeight = 14;
    if (indicators.hashRibbons.justRecovered) {
      totalScore += hrWeight; factors.push({ name: '⛏ Hash Ribbons BUY', signal: 'bullish', weight: hrWeight, contribution: hrWeight, urgent: true, strength: 1 });
      maxPossible += hrWeight;
    } else if (indicators.hashRibbons.recovering) {
      totalScore += hrWeight * 0.5; factors.push({ name: '⛏ Hash Ribbons Recovering', signal: 'bullish', weight: hrWeight, contribution: hrWeight * 0.5, strength: 0.5 });
      maxPossible += hrWeight;
    } else if (indicators.hashRibbons.capitulationStarted) {
      totalScore -= hrWeight; factors.push({ name: '⛏ Hash Ribbons Capitulation', signal: 'bearish', weight: hrWeight, contribution: -hrWeight, urgent: true, strength: 1 });
      maxPossible += hrWeight;
    } else {
      factors.push(add('⛏ Hash Ribbons', indicators.hashRibbons.signal, hrWeight, 0.7));
    }
  }

  // M2 Money Supply (strength from magnitude of YoY change)
  if (indicators.m2Signal) {
    let str = 0;
    if (indicators.m2Signal.yoyChange > 5) str = clamp((indicators.m2Signal.yoyChange - 5) / 10, 0, 1);
    else if (indicators.m2Signal.yoyChange < 0) str = clamp(Math.abs(indicators.m2Signal.yoyChange) / 5, 0, 1);
    factors.push(add('📊 M2 Money Supply', indicators.m2Signal.signal, 10, str));
  }

  // Fed Balance Sheet (strength from magnitude of monthly change)
  if (indicators.fedSignal) {
    const str = clamp(Math.abs(indicators.fedSignal.monthlyChange) / 2, 0, 1);
    factors.push(add('🏦 Fed Balance', indicators.fedSignal.signal, 10, str));
  }

  // 10Y Real Yield (FRED DFII10) — leading macro indicator
  // Strength from 30d change magnitude (1pp = max strength) + 90d trend confirmation
  if (indicators.realYieldSignal) {
    const ry = indicators.realYieldSignal;
    const str30 = clamp(Math.abs(ry.change30d) / 1, 0, 1);
    const str90 = clamp(Math.abs(ry.change90d) / 1.5, 0, 1);
    // Use the larger of the two as composite strength
    const str = Math.max(str30, str90 * 0.7);
    factors.push(add('📈 10Y Real Yield', ry.signal, 12, str));
  }

  // Delta Cap (MktCap − RealizedCap) — CoinMetrics proxy
  // Negative = bottom signal (2018, 2022 both crossed negative)
  // >50% of mkt cap = overheated
  if (indicators.onchainData && indicators.onchainData.success) {
    const mktCap = indicators.onchainData.marketCap;
    const realizedCap = indicators.onchainData.metrics?.mvrv?.realizedCap;
    if (mktCap > 0 && realizedCap > 0) {
      const deltaRatio = ((mktCap - realizedCap) / mktCap) * 100;
      let signal = 'neutral';
      let str = 0;
      if (deltaRatio < 0) { signal = 'bullish'; str = clamp(Math.abs(deltaRatio) / 20, 0, 1); }
      else if (deltaRatio > 50) { signal = 'bearish'; str = clamp((deltaRatio - 50) / 30, 0, 1); }
      if (signal !== 'neutral') factors.push(add('Δ Delta Cap', signal, 10, str));
    }
  }

  // Difficulty Adjustment (strength from magnitude)
  if (indicators.difficultyData) {
    const adj = indicators.difficultyData.adjustment;
    const str = clamp(Math.abs(adj) / 10, 0, 1);
    if (adj > 2) factors.push(add('⑫ Difficulty Adj', 'bullish', w.difficulty || 6, str));
    else if (adj < -5) factors.push(add('⑫ Difficulty Adj', 'bearish', w.difficulty || 6, str));
    else if (adj < -1) factors.push(add('⑫ Difficulty Adj', 'bearish', (w.difficulty || 6) * 0.5, str * 0.5));
    else factors.push(add('⑫ Difficulty Adj', 'neutral', w.difficulty || 6));
  }

  // Transaction Count (strength from ratio deviation)
  if (indicators.txCount && indicators.txCount.hasData) {
    const ratio = indicators.txCount.avg30d > 0 ? indicators.txCount.value / indicators.txCount.avg30d : 1;
    const str = clamp(Math.abs(ratio - 1) / 0.5, 0, 1);
    factors.push(add('⑬ Tx Count', indicators.txCount.signal, w.txCount || 8, str));
  }

  // Twitter Engagement (strength from engagement magnitude)
  if (indicators.twitterData) {
    let str = 0;
    if (indicators.twitterData.avgEngagement > 100) str = clamp(indicators.twitterData.avgEngagement / 500, 0, 1);
    else if (indicators.twitterData.avgEngagement < 20) str = clamp((20 - indicators.twitterData.avgEngagement) / 20, 0, 1);
    factors.push(add('⑭ Twitter Eng.', indicators.twitterData.signal, w.twitter || 4, str));
  }

  // === Futures Market Data (Binance) — top/bottom detection ===
  if (indicators.futuresData) {
    const fd = indicators.futuresData;
    // Funding rate: extreme positive = overheated longs (bearish), negative = squeeze potential (bullish)
    factors.push(add('⑮ Funding Rate', fd.frSignal, 10, fd.frStrength));
    // Long/Short ratio: extreme longs = top-heavy (bearish), extreme shorts = squeeze (bullish)
    factors.push(add('⑯ L/S Ratio', fd.lsSignal, 8, fd.lsStrength));
    // Taker buy/sell: aggressive market buying/selling
    factors.push(add('⑰ Taker B/S', fd.takerSignal, 8, fd.takerStrength));
  }

  const norm = ((totalScore + maxPossible) / (maxPossible * 2)) * 100;
  let action;
  // Symmetric thresholds: 50 = pure neutral, ±8 = action zones
  if (norm >= 58) action = 'BUY';
  else if (norm > 42) action = 'HOLD';
  else action = 'SELL';

  return { action, score: round(norm), factors, totalScore, maxPossible };
}

// ===== API FETCHERS (CORS-friendly: CoinPaprika, Binance, Mempool, Alternative.me) =====
async function fetchBTCPrice() {
  const r = await fetch(API.PRICE);
  const d = await r.json();
  return { price: d.quotes.USD.price, change24h: d.quotes.USD.percent_change_24h };
}
async function fetchBTCChart(days) {
  const { interval, limit } = binanceIntervalForDays(days);
  const r = await fetch(`${API.BINANCE_KLINES}?symbol=BTCUSDT&interval=${interval}&limit=${limit}`);
  const d = await r.json();
  return {
    prices: d.map(k => parseFloat(k[4])),
    volumes: d.map(k => parseFloat(k[5]))
  };
}

// Fetch daily candles with pagination for >1000 days (for cycle indicators)
async function fetchDailyCandles(minDays) {
  const limit = Math.min(minDays, 1000);
  const url = `${API.BINANCE_KLINES}?symbol=BTCUSDT&interval=1d&limit=${limit}`;
  const r = await fetch(url);
  const d = await r.json();
  let candles = d.map(k => ({ t: k[0], c: parseFloat(k[4]), v: parseFloat(k[5]) }));
  // Paginate if we need more than 1000
  if (minDays > 1000 && candles.length === 1000) {
    const endTime = candles[0].t - 1;
    const remaining = minDays - 1000;
    const url2 = `${API.BINANCE_KLINES}?symbol=BTCUSDT&interval=1d&endTime=${endTime}&limit=${Math.min(remaining, 1000)}`;
    const r2 = await fetch(url2);
    const d2 = await r2.json();
    const older = d2.map(k => ({ t: k[0], c: parseFloat(k[4]), v: parseFloat(k[5]) }));
    candles = [...older, ...candles];
  }
  return candles;
}

// ===== FETCH REAL ON-CHAIN DATA (CoinMetrics Community API via /api/onchain) =====
async function fetchOnChain() {
  try {
    const r = await fetch(API.ONCHAIN);
    if (!r.ok) return null;
    const d = await r.json();
    if (!d.success) return null;
    return d;
  } catch { return null; }
}

// Block reward schedule for Puell Multiple (fallback only)
function getBlockReward(date) {
  const halvingDates = [
    new Date('2012-11-28'),
    new Date('2016-07-09'),
    new Date('2020-05-11'),
    new Date('2024-04-20'),
  ];
  let reward = 50;
  for (const h of halvingDates) {
    if (date >= h) reward /= 2;
  }
  return reward;
}
async function fetchGlobal() {
  const r = await fetch(API.GLOBAL);
  const d = await r.json();
  return {
    data: {
      total_market_cap: { usd: d.market_cap_usd || 0 },
      market_cap_percentage: { btc: d.bitcoin_dominance_percentage || 0 },
      total_volume: { usd: d.volume_24h_usd || 0 }
    }
  };
}
async function fetchFearGreed() {
  try { const r = await fetch(API.FEAR_GREED); return r.ok ? await r.json() : null; }
  catch { return null; }
}
async function fetchHashRateSafe() {
  try {
    const r = await fetch(API.HASH_RATE);
    if (!r.ok) return '0';
    const d = await r.json();
    return d.currentHashrate ? Math.round(d.currentHashrate / 1e9).toString() : '0';
  } catch { return '0'; }
}

// ===== HASH RIBBONS (Miner Capitulation) =====
async function fetchHashRate3M() {
  try {
    const r = await fetch(API.HASH_RATE_3M);
    if (!r.ok) return [];
    const d = await r.json();
    return (d.hashrates || []).map(h => ({
      ts: h.timestamp * 1000,
      v: h.avgHashrate,
    }));
  } catch { return []; }
}

function calcHashRibbons(hrData) {
  if (!hrData || hrData.length < 62) return { hasData: false, signal: 'neutral' };

  const vals = hrData.map(h => h.v);
  const n = vals.length;

  function sma(arr, len) {
    if (arr.length < len) return null;
    return arr.slice(arr.length - len).reduce((a, b) => a + b, 0) / len;
  }

  const sma30 = sma(vals, 30);
  const sma60 = sma(vals, 60);
  if (!sma30 || !sma60) return { hasData: false, signal: 'neutral' };

  const delta = sma30 - sma60;
  const deltaPct = (delta / sma60) * 100;

  // Check for capitulation: 30 SMA < 60 SMA
  const isCapitulating = sma30 < sma60;

  // Check for recovering: 30 SMA increasing for 3+ days while still below 60
  let recovering = false;
  if (isCapitulating && vals.length >= 33) {
    const recent30 = vals.slice(vals.length - 3);
    const older30 = vals.slice(vals.length - 6, vals.length - 3);
    recovering = avg(recent30) > avg(older30);
  }

  // Check for recovered: current 30 SMA > 60 SMA, but was below recently
  const prev30_10d = sma(vals.slice(0, vals.length - 10), 30) || sma30;
  const prev60_10d = sma(vals.slice(0, vals.length - 10), 60) || sma60;
  const justRecovered = !isCapitulating && prev30_10d < prev60_10d;

  // Check capitulation start (30 crossed under 60 recently)
  const prev30_3d = sma(vals.slice(0, vals.length - 3), 30) || sma30;
  const prev60_3d = sma(vals.slice(0, vals.length - 3), 60) || sma60;
  const capitulationStarted = isCapitulating && prev30_3d > prev60_3d;

  // Determine status and signal
  let status, signal, icon;
  if (justRecovered) {
    status = 'Recovered'; signal = 'bullish'; icon = '🟢';
  } else if (recovering) {
    status = 'Recovering'; signal = 'bullish'; icon = '🟡';
  } else if (capitulationStarted) {
    status = 'Capitulation Start'; signal = 'bearish'; icon = '🔴';
  } else if (isCapitulating) {
    status = 'Capitulation'; signal = 'bearish'; icon = '🔴';
  } else {
    status = 'Healthy'; signal = 'bullish'; icon = '🟢';
  }

  // Capitulation zone markers for timeline
  const capitulationZones = [];
  let inCap = false, capStart = -1;
  for (let i = 30; i < n; i++) {
    const s30 = sma(vals.slice(0, i + 1), 30);
    const s60 = sma(vals.slice(0, i + 1), 60);
    if (!s30 || !s60) continue;
    if (s30 < s60 && !inCap) { inCap = true; capStart = i; }
    else if (s30 >= s60 && inCap) { inCap = false; capitulationZones.push({ start: capStart, end: i, pctStart: (capStart / n) * 100, pctEnd: (i / n) * 100 }); }
  }
  if (inCap) capitulationZones.push({ start: capStart, end: n - 1, pctStart: (capStart / n) * 100, pctEnd: 100 });

  // Current position in timeline
  const positionPct = 100; // always at the right edge (current time)

  return {
    hasData: true,
    sma30,
    sma60,
    delta,
    deltaPct,
    isCapitulating,
    recovering,
    justRecovered,
    capitulationStarted,
    status,
    signal,
    icon,
    capitulationZones,
    positionPct,
  };
}
async function fetchMempoolSafe() {
  try { const r = await fetch(API.MEMPOOL); return r.ok ? await r.json() : { count: null }; }
  catch { return { count: null }; }
}
async function fetchDifficultyAdjustment() {
  try {
    const r = await fetch(API.DIFFICULTY);
    if (!r.ok) return null;
    const d = await r.json();
    const diffArr = d.difficulty || [];
    if (diffArr.length === 0) return null;
    const latest = diffArr[diffArr.length - 1];
    const adjustment = latest.adjustment || 0;
    // Signal: positive adjustment = bullish (miners confident), negative = bearish
    const signal = adjustment > 0 ? 'bullish' : adjustment < -1 ? 'bearish' : 'neutral';
    return { adjustment, signal, height: latest.height, time: latest.time };
  }
  catch { return null; }
}
async function fetchTwitterEngagement() {
  try {
    const r = await fetch(API.TWITTER);
    if (!r.ok) return null;
    const tweets = await r.json();
    if (!Array.isArray(tweets) || tweets.length === 0) return null;
    let totalLikes = 0, totalRetweets = 0, recentTweets = 0;
    const now = Date.now();
    const dayAgo = now - 24 * 60 * 60 * 1000;
    for (const t of tweets) {
      totalLikes += t.like_count || 0;
      totalRetweets += t.retweet_count || 0;
      const tweetTime = new Date(t.date).getTime();
      if (tweetTime > dayAgo) recentTweets++;
    }
    const totalEngagement = totalLikes + totalRetweets;
    const avgEngagement = tweets.length > 0 ? totalEngagement / tweets.length : 0;
    const signal = avgEngagement > 100 ? 'bullish' : avgEngagement < 20 ? 'bearish' : 'neutral';
    return { totalEngagement, avgEngagement, recentTweets, tweetCount: tweets.length, signal };
  }
  catch { return null; }
}
async function fetchFuturesData() {
  try {
    const [fundRes, oiRes, lsRes, takerRes] = await Promise.all([
      fetch(API.FUNDING_RATE), fetch(API.OPEN_INTEREST),
      fetch(API.LS_RATIO), fetch(API.TAKER_BS),
    ]);
    const funding = fundRes.ok ? await fundRes.json() : null;
    const oi = oiRes.ok ? await oiRes.json() : null;
    const ls = lsRes.ok ? await lsRes.json() : null;
    const taker = takerRes.ok ? await takerRes.json() : null;
    if (!funding) return null;

    // Funding rate: positive = longs paying shorts = bullish bias (but extreme = overheated)
    const fr = parseFloat(funding.lastFundingRate) || 0;
    let frSignal = 'neutral', frStrength = 0;
    if (fr > 0.0003) { frSignal = 'bearish'; frStrength = clamp(fr / 0.001, 0, 1); } // overheated longs
    else if (fr < -0.0001) { frSignal = 'bullish'; frStrength = clamp(Math.abs(fr) / 0.001, 0, 1); } // shorts paying = potential squeeze

    // Long/Short ratio: >1.8 = too many longs (bearish), <0.8 = too many shorts (bullish)
    const lsRatio = ls && ls[0] ? parseFloat(ls[0].longShortRatio) || 1 : 1;
    let lsSignal = 'neutral', lsStrength = 0;
    if (lsRatio > 1.8) { lsSignal = 'bearish'; lsStrength = clamp((lsRatio - 1.8) / 1.0, 0, 1); }
    else if (lsRatio < 0.8) { lsSignal = 'bullish'; lsStrength = clamp((0.8 - lsRatio) / 0.5, 0, 1); }

    // Taker buy/sell ratio: >1.1 = aggressive buying, <0.9 = aggressive selling
    const takerRatio = taker && taker[0] ? parseFloat(taker[0].buySellRatio) || 1 : 1;
    let takerSignal = 'neutral', takerStrength = 0;
    if (takerRatio > 1.1) { takerSignal = 'bullish'; takerStrength = clamp((takerRatio - 1.1) / 0.4, 0, 1); }
    else if (takerRatio < 0.9) { takerSignal = 'bearish'; takerStrength = clamp((0.9 - takerRatio) / 0.4, 0, 1); }

    // Open interest (in BTC) — for display, not signal directly
    const openInterest = oi ? parseFloat(oi.openInterest) || 0 : 0;

    return { fundingRate: fr, frSignal, frStrength, lsRatio, lsSignal, lsStrength, takerRatio, takerSignal, takerStrength, openInterest };
  }
  catch { return null; }
}
async function fetchChainStats() {
  try {
    const r = await fetch(API.CHAIN_STATS);
    if (!r.ok) return null;
    const d = await r.json();
    return {
      totalFeesBtc: Math.abs((d.total_fees_btc || 0) / 1e8),
      nTx: d.n_tx || 0,
      difficulty: d.difficulty || 0,
      estTxVolumeUsd: d.estimated_transaction_volume_usd || 0,
      tradeVolumeUsd: d.trade_volume_usd || 0,
      tradeVolumeBtc: d.trade_volume_btc || 0,
      hashRate: d.hash_rate || 0,
      totalBtc: (d.totalbc || 0) / 1e8,
      timestamp: d.timestamp || 0,
    };
  } catch { return null; }
}

// ===== USDT DOMINANCE =====
async function fetchUSDTData() {
  try {
    const r = await fetch(API.USDT);
    if (!r.ok) return null;
    const d = await r.json();
    return { marketCap: d.quotes?.USD?.market_cap || 0, price: d.quotes?.USD?.price || 0 };
  } catch { return null; }
}

function calcUSDTDominance(usdtData, globalData) {
  if (!usdtData || !globalData || !globalData.data?.total_market_cap?.usd) return null;
  const totalMC = globalData.data.total_market_cap.usd;
  const usdtMC = usdtData.marketCap;
  const dominance = (usdtMC / totalMC) * 100;
  let signal = 'neutral';
  if (dominance > 8) signal = 'bullish';
  else if (dominance < 4) signal = 'bearish';
  return { dominance, usdtMC, totalMC, signal };
}

// ===== DXY (Dollar Index) =====
async function fetchDXY() {
  try {
    const r = await fetch(API.FOREX);
    if (!r.ok) return null;
    const d = await r.json();
    const rates = d.rates || {};
    // DXY formula: weighted geometric mean of USD vs 6 currencies
    const w = { EUR: 0.576, JPY: 0.136, GBP: 0.119, CAD: 0.091, SEK: 0.042, CHF: 0.036 };
    let dxy = 50.14348112;
    for (const [ccy, weight] of Object.entries(w)) {
      const rate = rates[ccy];
      if (!rate) return null;
      if (ccy === 'JPY') dxy *= Math.pow(rate, weight);
      else dxy *= Math.pow(1 / rate, weight);
    }
    return dxy;
  } catch { return null; }
}

function calcDXYSignal(dxy) {
  if (!dxy) return null;
  let signal = 'neutral';
  if (dxy > 105) signal = 'bearish';
  else if (dxy < 98) signal = 'bullish';
  return { value: dxy, signal };
}

// ===== M2 MONEY SUPPLY (FRED) =====
async function fetchM2() {
  try {
    const r = await fetch(API.FRED('M2SL'));
    if (!r.ok) return null;
    const d = await r.json();
    return (d.observations || []).map(o => ({ date: o.date, value: parseFloat(o.value) }));
  } catch { return null; }
}

function calcM2Signal(m2Data) {
  if (!m2Data || m2Data.length < 13) return null;
  const latest = m2Data[0].value;
  const oneYearAgo = m2Data[12]?.value || m2Data[m2Data.length - 1].value;
  const yoyChange = ((latest - oneYearAgo) / oneYearAgo) * 100;
  let signal = 'neutral';
  if (yoyChange > 5) signal = 'bullish';
  else if (yoyChange < 0) signal = 'bearish';
  return { value: latest, yoyChange, signal };
}

// ===== FED BALANCE SHEET (FRED WALCL) =====
async function fetchFedBalance() {
  try {
    const r = await fetch(API.FRED('WALCL'));
    if (!r.ok) return null;
    const d = await r.json();
    return (d.observations || []).map(o => ({ date: o.date, value: parseFloat(o.value) }));
  } catch { return null; }
}

function calcFedBalanceSignal(fedData) {
  if (!fedData || fedData.length < 5) return null;
  const latest = fedData[0].value;
  const fourWeeksAgo = fedData[4]?.value || fedData[fedData.length - 1].value;
  const monthlyChange = ((latest - fourWeeksAgo) / fourWeeksAgo) * 100;
  let signal = 'neutral';
  if (monthlyChange > 0.5) signal = 'bullish';
  else if (monthlyChange < -0.3) signal = 'bearish';
  return { value: latest, monthlyChange, signal };
}

// ===== 10Y REAL YIELD (FRED DFII10) — leading macro indicator =====
// Real Yield = nominal 10Y Treasury - 10Y inflation expectations (TIPS spread).
// Rising Real Yield = capital flows OUT of risk assets (BTC) — bearish.
// Falling Real Yield = liquidity tailwind for BTC — bullish.
// Leading indicator (M2 is lagging). Source: FRED via existing proxy.
async function fetchRealYield() {
  try {
    const r = await fetch(API.FRED('DFII10'));
    if (!r.ok) return null;
    const d = await r.json();
    return (d.observations || [])
      .filter(o => o.value !== '.')
      .map(o => ({ date: o.date, value: parseFloat(o.value) }));
  } catch { return null; }
}

function calcRealYieldSignal(ryData) {
  if (!ryData || ryData.length < 30) return null;
  const latest = ryData[0].value;
  // 30-day change (leading signal)
  const thirtyAgo = ryData[29]?.value ?? ryData[ryData.length - 1].value;
  const change30d = thirtyAgo ? latest - thirtyAgo : 0;
  // 90-day change (trend)
  const ninetyAgo = ryData[89]?.value ?? ryData[ryData.length - 1].value;
  const change90d = ninetyAgo ? latest - ninetyAgo : 0;

  // Signal thresholds: each 50bp rise in 30d = bearish, each 50bp drop = bullish
  let signal = 'neutral';
  if (change30d > 0.4) signal = 'bearish';
  else if (change30d < -0.3) signal = 'bullish';
  // Trend override: persistent uptrend (90d) reinforces bearish
  if (change90d > 0.6 && signal !== 'bearish') signal = 'bearish';
  else if (change90d < -0.6 && signal !== 'bullish') signal = 'bullish';

  return { value: latest, change30d, change90d, signal };
}


// ===== HISTORY =====
function saveHistory(entry) {
  let h = JSON.parse(localStorage.getItem('btc_signal_history') || '[]');
  h.unshift(entry);
  if (h.length > 30) h = h.slice(0, 30);
  localStorage.setItem('btc_signal_history', JSON.stringify(h));
}
function getHistory() { return JSON.parse(localStorage.getItem('btc_signal_history') || '[]'); }
function clearHistory() { localStorage.removeItem('btc_signal_history'); renderHistory(); }

function renderHistory() {
  const tb = $('historyBody');
  const h = getHistory();
  if (!h.length) {
    tb.innerHTML = '<tr><td colspan="10" class="empty-state">No signals yet</td></tr>'; return;
  }
  tb.innerHTML = h.map(e => `
    <tr>
      <td>${fmtTime(e.time)}</td>
      <td>${fmtPrice(e.price)}</td>
      <td>${e.efv ?? '—'}</td>
      <td>${e.harmonic ?? '—'}</td>
      <td>${e.boiling ?? '—'}</td>
      <td>${e.confluence ?? '—'}</td>
      <td>${e.momentum ?? '—'}</td>
      <td>${e.uvov != null ? round(e.uvov) : '—'}</td>
      <td>${e.fng ?? '—'}</td>
      <td><span class="signal-badge ${e.signal.toLowerCase()}">${e.signal}</span></td>
      <td>${e.confidence}%</td>
    </tr>
  `).join('');
}

// ===== NOTIFICATIONS =====
function notifySignalChange(newAction, score) {
  if (lastSignalAction === null) { lastSignalAction = newAction; return; }
  if (newAction !== lastSignalAction && Notification.permission === 'granted') {
    const emoji = newAction === 'BUY' ? '🟢' : newAction === 'SELL' ? '🔴' : '🟡';
    new Notification(`BTC Signal: ${newAction}`, {
      body: `Signal changed to ${newAction} with ${score}% confidence`,
      icon: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect fill="#f7931a" width="100" height="100" rx="20"/><text y=".8em" font-size="70" text-anchor="middle" x="50" fill="white" font-family="sans-serif">BTC</text></svg>'),
    });
  }
  lastSignalAction = newAction;
}

// ===== UI UPDATE =====
function renderUI(data) {
  const { price, change24h, rsi, efv, harmonic, boiling, confluence, momentum, uvov, halving, fearGreed, piCycle, divergence, rec, hashNum, mempoolCount, lastUpdated, nupl, mvrv, puellMultiple, chainStats, globalData, hashRibbons, usdtDominance, dxySignal, m2Signal, fedSignal, realYieldSignal, onchainData, difficultyData, txCount, twitterData, futuresData } = data;

  $('priceValue').textContent = fmtPrice(price);
  const ce = $('priceChange');
  ce.textContent = (change24h >= 0 ? '+' : '') + change24h.toFixed(2) + '%';
  ce.className = 'metric-change ' + (change24h >= 0 ? 'positive' : 'negative');

  const se = $('signalValue');
  se.textContent = rec.action;
  se.className = 'metric-signal ' + rec.action.toLowerCase();
  $('signalStrength').textContent = 'Signal Score: ' + rec.score + '%';

  $('hashValue').textContent = fmtHash(hashNum);
  const hashSub = $('hashSub');
  if (hashSub) hashSub.textContent = hashNum > 0 ? 'live network' : 'unavailable';
  $('mempoolValue').textContent = mempoolCount ? mempoolCount.toLocaleString() : '—';
  const mempoolSub = $('mempoolSub');
  if (mempoolSub) mempoolSub.textContent = mempoolCount != null ? 'pending txs' : 'unavailable';

  // Difficulty Adjustment
  if (difficultyData) {
    const adj = difficultyData.adjustment;
    const adjStr = (adj >= 0 ? '+' : '') + adj.toFixed(2) + '%';
    $('difficultyValue').textContent = adjStr;
    $('difficultyValue').style.color = adj > 0 ? '#22c55e' : adj < -1 ? '#ef4444' : '#f59e0b';
    const diffSub = $('difficultySub');
    if (diffSub) diffSub.textContent = adj > 0 ? 'miners confident' : adj < -1 ? 'miners stressed' : 'stable';
  } else {
    $('difficultyValue').textContent = '—';
    const diffSub = $('difficultySub');
    if (diffSub) diffSub.textContent = 'unavailable';
  }

  // Transaction Count
  if (txCount && txCount.hasData) {
    const txVal = txCount.value;
    const txStr = txVal >= 1e6 ? (txVal / 1e6).toFixed(2) + 'M' : txVal >= 1e3 ? (txVal / 1e3).toFixed(1) + 'K' : txVal.toFixed(0);
    $('txCountValue').textContent = txStr;
    const txSub = $('txCountSub');
    if (txSub) {
      const avgStr = txCount.avg30d >= 1e6 ? (txCount.avg30d / 1e6).toFixed(2) + 'M' : (txCount.avg30d / 1e3).toFixed(1) + 'K';
      txSub.textContent = `30d avg: ${avgStr} · on-chain`;
    }
    $('txCountValue').style.color = txCount.signal === 'bullish' ? '#22c55e' : txCount.signal === 'bearish' ? '#ef4444' : '#f59e0b';
  } else {
    $('txCountValue').textContent = '—';
    const txSub = $('txCountSub');
    if (txSub) txSub.textContent = 'unavailable';
  }

  // Twitter Engagement
  if (twitterData) {
    const avgEng = twitterData.avgEngagement;
    $('twitterValue').textContent = avgEng >= 1000 ? (avgEng / 1000).toFixed(1) + 'K' : avgEng.toFixed(0);
    const twSub = $('twitterSub');
    if (twSub) twSub.textContent = `${twitterData.recentTweets} tweets/24h · ${twitterData.tweetCount} total`;
    $('twitterValue').style.color = twitterData.signal === 'bullish' ? '#22c55e' : twitterData.signal === 'bearish' ? '#ef4444' : '#f59e0b';
  } else {
    $('twitterValue').textContent = '—';
    const twSub = $('twitterSub');
    if (twSub) twSub.textContent = 'unavailable';
  }

  // Futures data (funding rate, L/S ratio, taker B/S)
  if (futuresData) {
    const frEl = $('fundingValue');
    if (frEl) {
      frEl.textContent = (futuresData.fundingRate * 100).toFixed(4) + '%';
      frEl.style.color = futuresData.frSignal === 'bearish' ? '#ef4444' : futuresData.frSignal === 'bullish' ? '#22c55e' : '#f59e0b';
    }
    const frSub = $('fundingSub');
    if (frSub) frSub.textContent = futuresData.frSignal === 'bearish' ? 'overheated longs' : futuresData.frSignal === 'bullish' ? 'short squeeze risk' : 'balanced';

    const lsEl = $('lsRatioValue');
    if (lsEl) {
      lsEl.textContent = futuresData.lsRatio.toFixed(2);
      lsEl.style.color = futuresData.lsSignal === 'bearish' ? '#ef4444' : futuresData.lsSignal === 'bullish' ? '#22c55e' : '#f59e0b';
    }
    const lsSub = $('lsRatioSub');
    if (lsSub) lsSub.textContent = futuresData.lsSignal === 'bearish' ? 'too many longs' : futuresData.lsSignal === 'bullish' ? 'too many shorts' : 'balanced';

    const takerEl = $('takerValue');
    if (takerEl) {
      takerEl.textContent = futuresData.takerRatio.toFixed(3);
      takerEl.style.color = futuresData.takerSignal === 'bullish' ? '#22c55e' : futuresData.takerSignal === 'bearish' ? '#ef4444' : '#f59e0b';
    }
    const takerSub = $('takerSub');
    if (takerSub) takerSub.textContent = futuresData.takerSignal === 'bullish' ? 'buyers dominant' : futuresData.takerSignal === 'bearish' ? 'sellers dominant' : 'balanced';

    const oiEl = $('openInterestValue');
    if (oiEl) {
      oiEl.textContent = (futuresData.openInterest / 1000).toFixed(1) + 'K BTC';
    }
  }

  // Fear & Greed
  if (fearGreed) {
    $('fngValue').textContent = fearGreed.value;
    $('fngLabel').textContent = fearGreed.classification;
    $('fngFill').style.width = fearGreed.value + '%';
    const fngEl = $('fngValue');
    fngEl.style.color = fearGreed.value < 30 ? getCssVar('--green') : fearGreed.value > 70 ? getCssVar('--red') : getCssVar('--orange');
    $('fngTrend').textContent = 'Trend: ' + (fearGreed.trend > 0 ? '+' : '') + fearGreed.trend;
  }

  // Pi Cycle
  if (piCycle) {
    $('piCycleRatio').textContent = piCycle.ratio.toFixed(3);
    $('piCycleDist').textContent = (piCycle.distFromMultiplier >= 0 ? '+' : '') + piCycle.distFromMultiplier.toFixed(2) + '%';
    const piSignal = $('piCycleSignal');
    if (piCycle.above) {
      piSignal.textContent = '⚠ TOP SIGNAL';
      piSignal.className = 'indicator-status bearish';
      $('piCycleDist').style.color = getCssVar('--red');
    } else if (piCycle.ratio < 0.7) {
      piSignal.textContent = 'Accumulation Zone';
      piSignal.className = 'indicator-status bullish';
      $('piCycleDist').style.color = getCssVar('--green');
    } else {
      piSignal.textContent = 'Neutral';
      piSignal.className = 'indicator-status neutral';
      $('piCycleDist').style.color = getCssVar('--orange');
    }
    $('piCycleFill').style.width = (piCycle.ratio * 100) + '%';
  }

  // Divergence
  if (divergence) {
    $('divergenceSignal').textContent = divergence.bullish ? '⚡ Bullish Divergence' : divergence.bearish ? '⚡ Bearish Divergence' : 'No divergence';
    $('divergenceSignal').className = 'indicator-status ' + (divergence.bullish ? 'bullish' : divergence.bearish ? 'bearish' : 'neutral');
  }

  // Indicator cards (6)
  const inds = [
    { id: 'efv', label: 'EFV', v: efv.value, s: efv.signal },
    { id: 'harmonic', label: 'Harmonic', v: harmonic.value, s: harmonic.signal },
    { id: 'boiling', label: 'Boiling', v: boiling.value, s: boiling.signal },
    { id: 'confluence', label: 'Confluence', v: confluence.value, s: confluence.signal },
    { id: 'momentum', label: 'Momentum', v: momentum.value, s: momentum.signal },
    { id: 'uvov', label: 'UV-OV', v: uvov.value, s: uvov.signal },
  ];
  for (const ind of inds) {
    const val = $(ind.id + 'Value'), fill = $(ind.id + 'Fill'), st = $(ind.id + 'Status');
    if (val) val.textContent = ind.v ? round(ind.v).toString() : '—';
    if (fill) fill.style.width = (ind.v || 0) + '%';
    if (st) { st.textContent = ind.s.charAt(0).toUpperCase() + ind.s.slice(1); st.className = 'indicator-status ' + ind.s; }
  }
  // UV-OV raw
  if (uvov.raw != null) { const uv = $('uvovValue'); if (uv) uv.textContent = (uvov.raw >= 0 ? '+' : '') + uvov.raw.toFixed(1); }

  // Halving (40/80/135 Week Cycle)
  const phaseEl = $('halvingPhase');
  if (phaseEl) {
    phaseEl.textContent = halving.zone;
    phaseEl.style.color = halving.signal === 'bullish' ? getCssVar('--green') : halving.signal === 'bearish' ? getCssVar('--red') : getCssVar('--orange');
  }
  const weeksEl = $('halvingWeeks');
  if (weeksEl) weeksEl.textContent = halving.weeksSince + ' (' + halving.daysSince + 'd)';
  const nextZoneEl = $('halvingNextZone');
  if (nextZoneEl) nextZoneEl.textContent = halving.distanceLabel;
  const lastDateEl = $('halvingLastDate');
  if (lastDateEl) lastDateEl.textContent = halving.lastHalvingDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const weekLabel = $('halvingWeekLabel');
  if (weekLabel) weekLabel.textContent = `Week ${halving.weeksSince} of ${halving.totalWeeks} · ${halving.distanceLabel}`;

  // Highlight current zone card
  document.querySelectorAll('.halving-card').forEach(c => {
    c.className = c.className.replace(/zone-\w+/g, '');
  });
  const phaseCard = phaseEl ? phaseEl.closest('.halving-card') : null;
  if (phaseCard) phaseCard.classList.add(halving.zoneClass);

  // Timeline — segmented zones + marker
  const totalWeeks = halving.totalWeeks;
  const segEarly = $('htSegmentEarly');
  const segProfit = $('htSegmentProfit');
  const segDist = $('htSegmentDistribution');
  const segDca = $('htSegmentDca');

  if (segEarly) { segEarly.style.left = '0%'; segEarly.style.width = ((halving.profitStartWeek / totalWeeks) * 100) + '%'; }
  if (segProfit) { segProfit.style.left = ((halving.profitStartWeek / totalWeeks) * 100) + '%'; segProfit.style.width = (((halving.profitEndWeek - halving.profitStartWeek) / totalWeeks) * 100) + '%'; }
  if (segDist) { segDist.style.left = ((halving.profitEndWeek / totalWeeks) * 100) + '%'; segDist.style.width = (((halving.dcaStartWeek - halving.profitEndWeek) / totalWeeks) * 100) + '%'; }
  if (segDca) { segDca.style.left = ((halving.dcaStartWeek / totalWeeks) * 100) + '%'; segDca.style.width = (((totalWeeks - halving.dcaStartWeek) / totalWeeks) * 100) + '%'; }

  document.querySelectorAll('.ht-segment').forEach(s => s.classList.remove('active'));
  const activeSegment = document.querySelector(`.ht-segment[data-zone="${halving.zoneClass}"]`);
  if (activeSegment) activeSegment.classList.add('active');

  const posPct = halving.positionPct;
  const markerEl = $('htMarker');
  if (markerEl) markerEl.style.left = posPct + '%';
  const markerBubble = $('htMarkerBubble');
  if (markerBubble) markerBubble.textContent = 'W' + halving.weeksSince;

  // Hash Ribbons
  if (hashRibbons && hashRibbons.hasData) {
    const hrSig = $('hashRibbonsSignal');
    if (hrSig) hrSig.textContent = hashRibbons.icon + ' ' + hashRibbons.status;
    const hrStatusIcon = $('hrStatusIcon');
    if (hrStatusIcon) hrStatusIcon.textContent = hashRibbons.icon;
    const hrStatusLabel = $('hrStatusLabel');
    if (hrStatusLabel) { hrStatusLabel.textContent = hashRibbons.status; hrStatusLabel.style.color = hashRibbons.signal === 'bullish' ? getCssVar('--green') : getCssVar('--red'); }
    const hrSma30 = $('hrSma30');
    if (hrSma30) hrSma30.textContent = (hashRibbons.sma30 / 1e18).toFixed(1) + ' EH/s';
    const hrSma60 = $('hrSma60');
    if (hrSma60) hrSma60.textContent = (hashRibbons.sma60 / 1e18).toFixed(1) + ' EH/s';
    const hrDelta = $('hrDelta');
    if (hrDelta) { hrDelta.textContent = (hashRibbons.deltaPct >= 0 ? '+' : '') + hashRibbons.deltaPct.toFixed(2) + '%'; hrDelta.style.color = hashRibbons.deltaPct >= 0 ? getCssVar('--green') : getCssVar('--red'); }

    // Timeline — show capitulation zones
    const capFill = $('hrtCapitulation');
    if (capFill && hashRibbons.capitulationZones.length > 0) {
      const lastZone = hashRibbons.capitulationZones[hashRibbons.capitulationZones.length - 1];
      capFill.style.left = lastZone.pctStart + '%';
      capFill.style.width = (lastZone.pctEnd - lastZone.pctStart) + '%';
      capFill.style.display = 'block';
    } else if (capFill) {
      capFill.style.display = 'none';
    }
    const hrMarker = $('hrtMarker');
    if (hrMarker) hrMarker.style.left = '98%';

    // Event labels
    const capLabel = document.querySelector('#hrHistory .hr-event:nth-child(1)');
    const recLabel = document.querySelector('#hrHistory .hr-event:nth-child(2)');
    const recoveredLabel = $('hrRecoveredEvent');
    const buyLabel = $('hrBuyEvent');

    if (capLabel) capLabel.className = 'hr-event' + (hashRibbons.isCapitulating && !hashRibbons.recovering ? ' active-capitulation' : '');
    if (recLabel) recLabel.className = 'hr-event' + (hashRibbons.recovering ? ' active-recovering' : '');
    if (recoveredLabel) recoveredLabel.className = 'hr-event' + (hashRibbons.justRecovered ? ' active-recovered' : '');
    if (buyLabel) buyLabel.className = 'hr-event' + (hashRibbons.justRecovered ? ' active-buy' : '');
  }

  // Signal breakdown
  const bd = $('signalBreakdown'); bd.innerHTML = '';
  for (const f of rec.factors) {
    const r = document.createElement('div');
    r.className = 'signal-factor' + (f.urgent ? ' urgent' : '');
    const sign = f.contribution > 0 ? '+' + f.contribution : f.contribution < 0 ? f.contribution.toString() : '0';
    const cls = f.contribution > 0 ? 'bullish' : f.contribution < 0 ? 'bearish' : 'neutral';
    r.innerHTML = `<span class="factor-name">${f.name}</span><span class="factor-score ${cls}">${sign}</span>`;
    bd.appendChild(r);
  }

  // Total score bar
  const scoreFill = $('scoreFill');
  if (scoreFill) { scoreFill.style.width = rec.score + '%'; scoreFill.style.background = rec.score >= 60 ? getCssVar('--green') : rec.score >= 45 ? getCssVar('--orange') : getCssVar('--red'); }

  // On-chain metrics
  if (chainStats) {
    const feesEl = $('feesValue');
    if (feesEl) {
      feesEl.textContent = chainStats.totalFeesBtc.toFixed(1) + ' BTC';
      feesEl.className = 'onchain-value ' + (chainStats.totalFeesBtc > 1000 ? 'bullish' : chainStats.totalFeesBtc > 100 ? 'neutral' : '');
    }
    const feesSub = $('feesSub');
    if (feesSub) feesSub.textContent = chainStats.nTx.toLocaleString() + ' transactions (24h)';
    const volEl = $('volumeValue');
    if (volEl) {
      const v = chainStats.tradeVolumeUsd;
      volEl.textContent = v >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B' : '$' + (v / 1e6).toFixed(0) + 'M';
    }
    const volSub = $('volumeSub');
    if (volSub) volSub.textContent = 'BTC: ' + chainStats.tradeVolumeBtc.toLocaleString() + ' coins';

    // DXY
    if (dxySignal) {
      const dxyEl = $('dxyValue');
      if (dxyEl) {
        dxyEl.textContent = dxySignal.value.toFixed(2);
        dxyEl.className = 'onchain-value ' + (dxySignal.value > 105 ? 'bearish' : dxySignal.value < 98 ? 'bullish' : 'neutral');
      }
      const dxySub = $('dxySub');
      if (dxySub) dxySub.textContent = dxySignal.value > 105 ? 'Strong USD — risk off' : dxySignal.value < 98 ? 'Weak USD — risk on' : 'Neutral';
    }

    // M2
    if (m2Signal) {
      const m2El = $('m2Value');
      if (m2El) {
        m2El.textContent = '$' + (m2Signal.value / 1000).toFixed(1) + 'T';
        m2El.className = 'onchain-value ' + m2Signal.signal;
      }
      const m2Sub = $('m2Sub');
      if (m2Sub) m2Sub.textContent = 'YoY: ' + (m2Signal.yoyChange >= 0 ? '+' : '') + m2Signal.yoyChange.toFixed(1) + '%';
    }

    // Fed Balance Sheet
    if (fedSignal) {
      const fedEl = $('fedValue');
      if (fedEl) {
        fedEl.textContent = '$' + (fedSignal.value / 1e6).toFixed(2) + 'T';
        fedEl.className = 'onchain-value ' + fedSignal.signal;
      }
      const fedSub = $('fedSub');
      if (fedSub) fedSub.textContent = '4wk Δ: ' + (fedSignal.monthlyChange >= 0 ? '+' : '') + fedSignal.monthlyChange.toFixed(2) + '%';
    }

    // 10Y Real Yield (FRED DFII10) — leading macro indicator
    if (realYieldSignal) {
      const ryEl = $('realYieldValue');
      if (ryEl) {
        ryEl.textContent = realYieldSignal.value.toFixed(2) + '%';
        ryEl.className = 'onchain-value ' + realYieldSignal.signal;
      }
      const rySub = $('realYieldSub');
      if (rySub) {
        const c30 = realYieldSignal.change30d;
        const c90 = realYieldSignal.change90d;
        const arrow30 = c30 >= 0 ? '↑' : '↓';
        const arrow90 = c90 >= 0 ? '↑' : '↓';
        rySub.textContent = `30d ${arrow30}${Math.abs(c30).toFixed(2)}pp · 90d ${arrow90}${Math.abs(c90).toFixed(2)}pp`;
      }
    }
  } else {
    const feesEl = $('feesValue');
    if (feesEl) feesEl.textContent = '—';
    const volEl = $('volumeValue');
    if (volEl) volEl.textContent = '—';
  }

  if (globalData && globalData.data) {
    const dom = globalData.data.market_cap_percentage.btc;
    const domEl = $('dominanceValue');
    if (domEl) {
      domEl.textContent = dom.toFixed(2) + '%';
      domEl.className = 'onchain-value ' + (dom > 60 ? 'bullish' : dom > 50 ? 'neutral' : 'bearish');
    }
    const domSub = $('dominanceSub');
    if (domSub) domSub.textContent = 'Market cap: $' + (globalData.data.total_market_cap.usd / 1e12).toFixed(2) + 'T';
  }

  // USDT Dominance
  if (usdtDominance) {
    const usdtDomEl = $('usdtDomValue');
    if (usdtDomEl) {
      usdtDomEl.textContent = usdtDominance.dominance.toFixed(2) + '%';
      usdtDomEl.className = 'onchain-value ' + (usdtDominance.dominance > 8 ? 'bullish' : usdtDominance.dominance < 4 ? 'bearish' : 'neutral');
    }
    const usdtDomSub = $('usdtDomSub');
    if (usdtDomSub) usdtDomSub.textContent = '$' + (usdtDominance.usdtMC / 1e9).toFixed(1) + 'B market cap';
  }

  if (nupl) {
    const nuplEl = $('nuplValue');
    const nuplFill = $('nuplFill');
    const nuplSub = $('nuplSub');
    if (nuplEl) {
      if (nupl.hasData) {
        nuplEl.textContent = (nupl.value >= 0 ? '+' : '') + nupl.value.toFixed(1) + '%';
        nuplEl.className = 'onchain-value ' + nupl.signal;
        if (nupl.label) nuplEl.title = nupl.label;
      } else {
        nuplEl.textContent = '—';
      }
    }
    if (nuplFill) {
      const w = nupl.hasData ? clamp(50 + nupl.value / 1.5, 0, 100) : 0;
      nuplFill.style.width = w + '%';
      nuplFill.style.background = nupl.signal === 'bearish' ? getCssVar('--red') : nupl.signal === 'bullish' ? getCssVar('--green') : getCssVar('--orange');
    }
    if (nuplSub) nuplSub.textContent = nupl.hasData
      ? `Realized: $${Math.round(nupl.realizedPrice).toLocaleString()} · ${nupl.label || ''}${nupl.source === 'CoinMetrics' ? ' (on-chain)' : ` (${nupl.maLen}d MA)`}`
      : 'Need 365+ daily candles';
  }

  if (mvrv) {
    const mvrvEl = $('mvrvValue');
    const mvrvFill = $('mvrvFill');
    const mvrvSub = $('mvrvSub');
    if (mvrvEl) {
      if (mvrv.hasData) {
        mvrvEl.textContent = 'Z:' + (mvrv.value >= 0 ? '+' : '') + mvrv.value.toFixed(2);
        mvrvEl.className = 'onchain-value ' + mvrv.signal;
        if (mvrv.mvrv) mvrvEl.title = 'MVRV Ratio: ' + mvrv.mvrv.toFixed(2);
      } else {
        mvrvEl.textContent = '—';
      }
    }
    if (mvrvFill) {
      const w = mvrv.hasData ? clamp(50 + mvrv.value * 8, 0, 100) : 0;
      mvrvFill.style.width = w + '%';
      mvrvFill.style.background = mvrv.signal === 'bearish' ? getCssVar('--red') : mvrv.signal === 'bullish' ? getCssVar('--green') : getCssVar('--orange');
    }
    if (mvrvSub) mvrvSub.textContent = mvrv.hasData
      ? `Ratio: ${mvrv.mvrv ? mvrv.mvrv.toFixed(2) + 'x' : '—'}${mvrv.source === 'CoinMetrics' ? ' · on-chain' : ` · ${mvrv.maLen || 365}d MA`}`
      : 'Need 365+ daily candles';
  }

  // Delta Cap = Market Cap − Realized Cap (from CoinMetrics proxy)
  // Negative Delta Cap = macro bottom signal (2018, 2022 bottoms both crossed negative)
  // Very high Delta Cap (>50% of MktCap) = overheated top
  let deltaCapSignal = null;
  if (nupl && nupl.hasData && onchainData && onchainData.success && onchainData.marketCap) {
    const mktCap = onchainData.marketCap;
    const realizedCap = onchainData.metrics.mvrv.realizedCap;
    if (realizedCap > 0) {
      const deltaCap = mktCap - realizedCap;
      const deltaRatio = (deltaCap / mktCap) * 100;
      let signal = 'neutral';
      if (deltaRatio < 0) signal = 'bullish';
      else if (deltaRatio > 50) signal = 'bearish';
      deltaCapSignal = { signal, deltaRatio };
      const dcEl = $('deltaCapValue');
      if (dcEl) {
        const billions = deltaCap / 1e9;
        dcEl.textContent = (deltaCap >= 0 ? '+' : '') + '$' + Math.abs(billions).toFixed(1) + 'B';
        dcEl.className = 'onchain-value ' + signal;
        dcEl.title = `Mkt Cap: $${(mktCap/1e9).toFixed(1)}B − Realized: $${(realizedCap/1e9).toFixed(1)}B`;
      }
      const dcSub = $('deltaCapSub');
      if (dcSub) dcSub.textContent = `${deltaRatio >= 0 ? '+' : ''}${deltaRatio.toFixed(1)}% of mkt cap${signal === 'bullish' ? ' · bottom zone' : signal === 'bearish' ? ' · overheated' : ''}`;
      const dcFill = $('deltaCapFill');
      if (dcFill) {
        const w = clamp((deltaRatio + 30) / 100 * 100, 0, 100);
        dcFill.style.width = w + '%';
        dcFill.style.background = signal === 'bullish' ? getCssVar('--green') : signal === 'bearish' ? getCssVar('--red') : getCssVar('--orange');
      }
    }
  }
  if (!deltaCapSignal) {
    const dcEl = $('deltaCapValue');
    if (dcEl) dcEl.textContent = '—';
    const dcSub = $('deltaCapSub');
    if (dcSub) dcSub.textContent = 'unavailable';
  }

  // Puell Multiple
  if (puellMultiple) {
    const puellEl = $('puellValue');
    if (puellEl) {
      if (puellMultiple.hasData) {
        puellEl.textContent = puellMultiple.value.toFixed(2);
        puellEl.className = 'onchain-value ' + puellMultiple.signal;
      } else {
        puellEl.textContent = '—';
      }
    }
    const puellFill = $('puellFill');
    if (puellFill) {
      const w = puellMultiple.hasData ? clamp(puellMultiple.value * 20, 0, 100) : 0;
      puellFill.style.width = w + '%';
      puellFill.style.background = puellMultiple.signal === 'bearish' ? getCssVar('--red') : puellMultiple.signal === 'bullish' ? getCssVar('--green') : getCssVar('--orange');
    }
    const puellSub = $('puellSub');
    if (puellSub) puellSub.textContent = puellMultiple.hasData
      ? `Rev: $${(puellMultiple.todayRevenue / 1e6).toFixed(1)}M vs avg $${(puellMultiple.avgRevenue / 1e6).toFixed(1)}M${puellMultiple.source === 'CoinMetrics' ? ' · on-chain' : ''}`
      : 'Need 365+ daily candles';
  }

  $('lastUpdated').textContent = 'Updated: ' + lastUpdated;

  // ===== CYCLE POSITION GAUGE =====
  const cycleIndicators = [];
  let cycleScore = 50; // 0=bottom, 50=neutral, 100=top

  // Pi Cycle (weight: 25)
  if (piCycle) {
    let pcScore = 50;
    if (piCycle.above) pcScore = 95;
    else if (piCycle.ratio < 0.7) pcScore = 10;
    else pcScore = clamp(piCycle.ratio * 50, 20, 80);
    cycleIndicators.push({ name: 'Pi Cycle', score: pcScore, signal: piCycle.signal });
  }
  // Halving (weight: 20)
  if (halving) {
    let hScore = 50;
    if (halving.zoneClass === 'zone-early') hScore = 20;
    else if (halving.zoneClass === 'zone-profit') hScore = 60;
    else if (halving.zoneClass === 'zone-distribution') hScore = 90;
    else if (halving.zoneClass === 'zone-dca') hScore = 10;
    cycleIndicators.push({ name: 'Halving', score: hScore, signal: halving.signal });
  }
  // NUPL (weight: 20)
  if (nupl && nupl.hasData) {
    let nScore = clamp(50 + nupl.value * 1.2, 0, 100);
    cycleIndicators.push({ name: 'NUPL', score: nScore, signal: nupl.signal });
  }
  // MVRV (weight: 15)
  if (mvrv && mvrv.hasData) {
    let mScore = clamp(50 + mvrv.value * 8, 0, 100);
    cycleIndicators.push({ name: 'MVRV', score: mScore, signal: mvrv.signal });
  }
  // Puell (weight: 10)
  if (puellMultiple && puellMultiple.hasData) {
    let pScore = clamp(puellMultiple.value * 25, 0, 100);
    cycleIndicators.push({ name: 'Puell', score: pScore, signal: puellMultiple.signal });
  }
  // Hash Ribbons (weight: 10)
  if (hashRibbons && hashRibbons.hasData) {
    let hrScore = 50;
    if (hashRibbons.capitulationStarted) hrScore = 5;
    else if (hashRibbons.justRecovered) hrScore = 15;
    else if (hashRibbons.recovering) hrScore = 25;
    cycleIndicators.push({ name: 'Hash Ribbons', score: hrScore, signal: hashRibbons.signal });
  }

  if (cycleIndicators.length > 0) {
    cycleScore = Math.round(avg(cycleIndicators.map(i => i.score)));
  }

  // Update gauge marker
  const gaugeMarker = $('cycleGaugeMarker');
  if (gaugeMarker) gaugeMarker.style.left = cycleScore + '%';
  const gaugeBubble = $('cycleGaugeBubble');
  if (gaugeBubble) {
    gaugeBubble.textContent = cycleScore + '%';
    const color = cycleScore > 70 ? getCssVar('--red') : cycleScore < 30 ? getCssVar('--green') : getCssVar('--orange');
    gaugeBubble.style.background = color;
    gaugeBubble.style.color = cycleScore > 70 || cycleScore < 30 ? '#000' : '#fff';
  }

  // Update label
  const cycleLabel = $('cyclePositionLabel');
  if (cycleLabel) {
    let label = 'Neutral';
    if (cycleScore > 75) label = '⚠ Near Cycle Top — Take Profit';
    else if (cycleScore > 60) label = 'Profit Zone — Watch for Exit';
    else if (cycleScore < 25) label = '🟢 Accumulation Zone — DCA';
    else if (cycleScore < 40) label = 'Approaching Bottom — Prepare to Buy';
    cycleLabel.textContent = label;
    cycleLabel.style.color = cycleScore > 70 ? getCssVar('--red') : cycleScore < 30 ? getCssVar('--green') : getCssVar('--orange');
  }

  // Update indicator breakdown
  const gaugeInds = $('cycleGaugeIndicators');
  if (gaugeInds) {
    gaugeInds.innerHTML = cycleIndicators.map(i => {
      const cls = i.score > 65 ? 'bearish' : i.score < 35 ? 'bullish' : 'neutral';
      const arrow = i.score > 65 ? '↑' : i.score < 35 ? '↓' : '→';
      return `<span class="cycle-ind ${cls}">${i.name}: ${arrow} ${Math.round(i.score)}</span>`;
    }).join('');
  }
}

// ===== TRADINGVIEW =====
function getTradingViewOverrides() {
  const theme = getCurrentTheme();
  return {
    theme: theme,
    toolbar_bg: getCssVar('--bg-card'),
    overrides: {
      'paneProperties.background': getCssVar('--bg-chart'),
      'paneProperties.vertGridProperties.color': getCssVar('--grid-color'),
      'paneProperties.horzGridProperties.color': getCssVar('--grid-color'),
      'scalesProperties.textColor': getCssVar('--text-muted'),
      'mainSeriesProperties.candleStyle.upColor': getCssVar('--green'),
      'mainSeriesProperties.candleStyle.downColor': getCssVar('--red'),
      'mainSeriesProperties.candleStyle.wickUpColor': getCssVar('--green'),
      'mainSeriesProperties.candleStyle.wickDownColor': getCssVar('--red'),
    },
  };
}

function initTradingView() {
  if (typeof TradingView === 'undefined') { setTimeout(initTradingView, 500); return; }
  const container = document.getElementById('tv-chart');
  if (!container) return;
  container.innerHTML = '';
  const themeCfg = getTradingViewOverrides();
  new TradingView.widget({
    container_id: 'tv-chart',
    symbol: 'BINANCE:BTCUSDT',
    interval: '1M',
    timezone: 'Etc/UTC',
    style: '1',
    autosize: true,
    locale: 'en',
    enable_publishing: false,
    hide_side_toolbar: false,
    allow_symbol_change: false,
    studies: ['RSI@tv-basicstudies', 'MACD@tv-basicstudies', 'StochasticRSI@tv-basicstudies', 'CCI@tv-basicstudies', 'BB@tv-basicstudies'],
    disabled_features: ['use_localstorage_for_settings', 'volume_force_overlay'],
    ...themeCfg,
  });
}

// ===== WEIGHTS UI =====
function renderWeightsPanel() {
  const w = getWeights();
  const container = $('weightsPanel');
  if (!container) return;
  container.innerHTML = '';
  const items = [
    { key: 'taGroup', label: 'TA Group' },
    { key: 'boiling', label: 'Boiling' }, { key: 'momentum', label: 'Momentum' },
    { key: 'uvov', label: 'UV-OV' }, { key: 'halving', label: 'Halving' },
    { key: 'fearGreed', label: 'F&G' }, { key: 'rsi', label: 'RSI' },
    { key: 'onchainCycle', label: 'On-Chain Cycle' },
    { key: 'difficulty', label: 'Difficulty' }, { key: 'txCount', label: 'Tx Count' }, { key: 'twitter', label: 'Twitter' },
  ];
  for (const item of items) {
    const val = w[item.key] ?? DEFAULT_WEIGHTS[item.key] ?? 10;
    const div = document.createElement('div');
    div.className = 'weight-item';
    div.innerHTML = `
      <span class="weight-label">${item.label}</span>
      <input type="range" class="weight-slider" data-key="${item.key}" min="0" max="25" value="${val}">
      <span class="weight-value" id="wv-${item.key}">${val}</span>
    `;
    container.appendChild(div);
  }
  // Reset button
  const resetBtn = document.createElement('button');
  resetBtn.className = 'btn btn-sm';
  resetBtn.textContent = 'Reset Defaults';
  resetBtn.style.marginTop = '12px';
  resetBtn.addEventListener('click', () => { saveWeights(resetWeights()); renderWeightsPanel(); });
  container.appendChild(resetBtn);

  // Event listeners
  container.querySelectorAll('.weight-slider').forEach(sl => {
    sl.addEventListener('input', () => {
      const w2 = getWeights();
      w2[sl.dataset.key] = parseInt(sl.value, 10);
      saveWeights(w2);
      const valSpan = $('wv-' + sl.dataset.key);
      if (valSpan) valSpan.textContent = sl.value;
    });
  });
}

// ===== TIMEFRAME SELECTOR =====
function renderTimeframeSelector() {
  const container = $('timeframeSelector');
  if (!container) return;
  container.innerHTML = '';
  for (const tf of TF_OPTIONS) {
    const btn = document.createElement('button');
    btn.className = 'tf-btn' + (tf === currentTimeframe ? ' active' : '');
    btn.textContent = tf === '365' ? '1Y' : tf === '180' ? '6M' : tf + 'D';
    btn.dataset.tf = tf;
    btn.addEventListener('click', () => {
      currentTimeframe = tf;
      renderTimeframeSelector();
      refreshDashboard();
    });
    container.appendChild(btn);
  }
}

// ===== MAIN REFRESH =====
async function refreshDashboard() {
  const btn = $('refreshBtn');
  btn.disabled = true; btn.innerHTML = '<span class="refresh-icon" style="display:inline-block;animation:spin 0.5s linear infinite">⟳</span>';

  try {
    const [priceRes, chartRes, globalRes, fearGreedRes, hashText, mempoolRes, chainRes, hr3mRes, usdtRes, dxyRes, m2Res, fedRes, realYieldRes, dailyCandlesRes, onchainRes, difficultyRes, twitterRes, futuresRes] = await Promise.allSettled([
      fetchBTCPrice(), fetchBTCChart(currentTimeframe), fetchGlobal(),
      fetchFearGreed(), fetchHashRateSafe(), fetchMempoolSafe(), fetchChainStats(),
      fetchHashRate3M(), fetchUSDTData(), fetchDXY(),
      fetchM2(), fetchFedBalance(), fetchRealYield(), fetchDailyCandles(1500),
      fetchOnChain(),
      fetchDifficultyAdjustment(),
      fetchTwitterEngagement(),
      fetchFuturesData(),
    ]);

    const priceData = priceRes.status === 'fulfilled' ? priceRes.value : { price: null, change24h: 0 };
    const chartData = chartRes.status === 'fulfilled' ? chartRes.value : { prices: [], volumes: null };
    const globalData = globalRes.status === 'fulfilled' ? globalRes.value : null;
    const fearGreedData = fearGreedRes.status === 'fulfilled' ? fearGreedRes.value : null;
    const hashNum = hashText.status === 'fulfilled' ? parseInt(hashText.value || '0', 10) : 0;
    const mempoolCount = mempoolRes.status === 'fulfilled' && mempoolRes.value.count != null ? mempoolRes.value.count : null;
    const chainStats = chainRes.status === 'fulfilled' ? chainRes.value : null;
    const hr3mData = hr3mRes.status === 'fulfilled' ? hr3mRes.value : [];
    const usdtData = usdtRes.status === 'fulfilled' ? usdtRes.value : null;
    const dxyValue = dxyRes.status === 'fulfilled' ? dxyRes.value : null;
    const m2Data = m2Res.status === 'fulfilled' ? m2Res.value : null;
    const fedData = fedRes.status === 'fulfilled' ? fedRes.value : null;
    const realYieldData = realYieldRes.status === 'fulfilled' ? realYieldRes.value : null;
    const dailyCandles = dailyCandlesRes.status === 'fulfilled' ? dailyCandlesRes.value : [];
    const dailyPrices = dailyCandles.map(c => c.c);
    const onchainData = onchainRes.status === 'fulfilled' ? onchainRes.value : null;
    const difficultyData = difficultyRes.status === 'fulfilled' ? difficultyRes.value : null;
    const twitterData = twitterRes.status === 'fulfilled' ? twitterRes.value : null;
    const futuresData = futuresRes.status === 'fulfilled' ? futuresRes.value : null;

    if (!priceData.price || !chartData.prices.length) {
      throw new Error('No price data');
    }

    const { prices, volumes } = chartData;
    const weights = getWeights();

    const rsi = calcRSIValue(prices);
    const efv = calcAdaptiveEFV(prices);
    const harmonic = calcFractalHarmonic(prices);
    const boiling = calcBoilingPoint(prices, volumes);
    const confluence = calcConfluence(prices);
    const momentum = calcMarketMomentum(prices, globalData);
    const uvov = calcUVOV(prices);
    const halving = calcHalvingCycle();
    const fearGreed = calcFearGreed(fearGreedData);
    const piCycle = calcPiCycle(dailyPrices.length >= 350 ? dailyPrices : prices);
    const divergence = calcDivergence(prices);

    // ===== ON-CHAIN METRICS: real data from CoinMetrics, fallback to proxy =====
    let nupl, mvrv, puellMultiple, txCount;
    if (onchainData && onchainData.success) {
      const m = onchainData.metrics;
      nupl = {
        value: m.nupl.value != null ? m.nupl.value * 100 : null,
        signal: m.nupl.signal,
        realizedPrice: m.nupl.realizedPrice,
        hasData: m.nupl.value != null && isFinite(m.nupl.value),
        label: m.nupl.label,
        source: 'CoinMetrics'
      };
      mvrv = {
        value: m.mvrvZScore.value,
        signal: m.mvrvZScore.signal,
        mvrv: m.mvrvZScore.mvrv,
        hasData: m.mvrvZScore.value != null && isFinite(m.mvrvZScore.value),
        source: 'CoinMetrics'
      };
      puellMultiple = {
        value: m.puellMultiple.value,
        signal: m.puellMultiple.signal,
        todayRevenue: m.puellMultiple.todayIssuance,
        avgRevenue: m.puellMultiple.avgIssuance,
        hasData: m.puellMultiple.value > 0,
        source: 'CoinMetrics'
      };
      txCount = {
        value: m.txCount.value,
        signal: m.txCount.signal,
        avg30d: m.txCount.avg30d,
        hasData: m.txCount.value > 0,
        source: 'CoinMetrics'
      };
    } else {
      // Fallback to proxy calculations (4yr MA)
      nupl = calcNUPL(dailyPrices.length >= 365 ? dailyPrices : prices);
      mvrv = calcMVRVZScore(dailyPrices.length >= 365 ? dailyPrices : prices);
      puellMultiple = calcPuellMultiple(dailyCandles.length >= 365 ? dailyCandles : null);
      txCount = { value: 0, signal: 'neutral', avg30d: 0, hasData: false };
    }
    const hashRibbons = calcHashRibbons(hr3mData);
    const usdtDominance = calcUSDTDominance(usdtData, globalData);
    const dxySignal = calcDXYSignal(dxyValue);
    const m2Signal = calcM2Signal(m2Data);
    const fedSignal = calcFedBalanceSignal(fedData);
    const realYieldSignal = calcRealYieldSignal(realYieldData);

    let patterns = [], ohlcData = null, srLevels = [];
    try {
      const ohlc = await fetchBTCOhlc(currentTimeframe);
      if (ohlc && ohlc.length > 0) {
        ohlcData = ohlc;
        patterns = detectAllPatterns(ohlc, currentTimeframe);
        const pct = SWING_THRESHOLD[currentTimeframe] || 3;
        const pivots = findSwingPoints(ohlc, pct);
        srLevels = findSRLevels(pivots, ohlc.map(c => c.c), priceData.price);
      }
    } catch (e) { /* OHLC/pattern detection non-critical */ }

    const indicators = { efv, harmonic, boiling, confluence, momentum, uvov, halving, fearGreed, piCycle, divergence, rsi, nupl, mvrv, puellMultiple, hashRibbons, m2Signal, fedSignal, realYieldSignal, onchainData, difficultyData, txCount, twitterData, futuresData };
    const rec = calcRecommendation(indicators, weights);

    const now = new Date();
    const lastUpdated = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    renderUI({
      price: priceData.price, change24h: priceData.change24h,
      rsi, efv, harmonic, boiling, confluence, momentum, uvov, halving, fearGreed, piCycle, divergence, rec,
      nupl, mvrv, puellMultiple, chainStats, globalData,
      hashNum, mempoolCount, lastUpdated,
      hashRibbons, usdtDominance, dxySignal, m2Signal, fedSignal, realYieldSignal, onchainData,
      difficultyData, txCount, twitterData, futuresData,
    });

    renderPatterns(patterns);
    renderSRLevels(srLevels, priceData.price);

    lastOhlcForCanvas = ohlcData;
    lastSRForCanvas = srLevels;
    lastCurrentPrice = priceData.price;
    if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(() => drawPatternCanvas(lastOhlcForCanvas, lastRenderedPatterns, lastSRForCanvas, lastCurrentPrice));

    if (ohlcData) {
      updatePatternOutcomes(priceData.price);
      recordPatterns(patterns, priceData.price);
      renderPatternStats();
    }
    checkAlerts(patterns, priceData.price);
    renderCorrelation();

    try {
      const mtfData = await fetchAllMtfData();
      renderMtfConsensus(mtfData);
    } catch (e) { /* MTF non-critical */ }

    notifySignalChange(rec.action, rec.score);

    saveHistory({
      time: now.getTime(), price: priceData.price, signal: rec.action, confidence: rec.score,
      efv: round(efv.value), harmonic: round(harmonic.value), boiling: round(boiling.value),
      confluence: round(confluence.value), momentum: round(momentum.value),
      uvov: uvov.raw != null ? round(uvov.raw) : null, fng: fearGreed.value,
    });
    renderHistory();

  } catch (err) {
    console.error('Refresh failed:', err);
    $('priceValue').textContent = 'Error';
    $('priceChange').textContent = 'Failed';
    $('signalValue').textContent = 'ERROR';
    $('signalValue').className = 'metric-signal waiting';
  }

  btn.disabled = false; btn.innerHTML = '<span class="refresh-icon">⟳</span>';
}

// ===== AUTO-REFRESH =====
function startAutoRefresh() {
  if (autoRefreshTimer) clearInterval(autoRefreshTimer);
  autoRefreshTimer = setInterval(refreshDashboard, 60000);
}
function stopAutoRefresh() { if (autoRefreshTimer) { clearInterval(autoRefreshTimer); autoRefreshTimer = null; } }

// ===== CHART PATTERN ANALYSIS =====
const SWING_THRESHOLD = { '7': 1.5, '30': 2.5, '90': 3, '180': 3, '365': 3 };

async function fetchBTCOhlc(days) {
  const { interval, limit } = binanceIntervalForDays(days);
  const r = await fetch(`${API.BINANCE_KLINES}?symbol=BTCUSDT&interval=${interval}&limit=${limit}`);
  const d = await r.json();
  return d.map(k => ({
    t: k[0], o: parseFloat(k[1]), h: parseFloat(k[2]),
    l: parseFloat(k[3]), c: parseFloat(k[4]), v: parseFloat(k[5])
  }));
}

function findSwingPoints(candles, pct) {
  const pivots = [];
  if (candles.length < 5) return pivots;
  const h = c => c.h, l = c => c.l;
  let dir = 0, hi = 0, hP = h(candles[0]), li = 0, lP = l(candles[0]);
  for (let i = 1; i < candles.length; i++) {
    if (dir >= 0) {
      if (h(candles[i]) > hP) { hP = h(candles[i]); hi = i; }
      if (hP > 0 && ((hP - l(candles[i])) / hP) * 100 >= pct) {
        pivots.push({ i: hi, p: hP, t: 'H' }); lP = l(candles[i]); li = i; dir = -1;
        continue;
      }
    }
    if (dir <= 0) {
      if (l(candles[i]) < lP) { lP = l(candles[i]); li = i; }
      if (lP > 0 && ((h(candles[i]) - lP) / lP) * 100 >= pct) {
        pivots.push({ i: li, p: lP, t: 'L' }); hP = h(candles[i]); hi = i; dir = 1;
      }
    }
  }
  if (pivots.length) {
    const last = pivots[pivots.length - 1];
    pivots.push({ i: candles.length - 1, p: last.t === 'H' ? l(candles[candles.length - 1]) : h(candles[candles.length - 1]), t: last.t === 'H' ? 'L' : 'H' });
  }
  return pivots;
}

function P(pivots, t) { return pivots.filter(x => x.t === t).map(x => x.p); }

function diffPct(a, b) { return Math.abs(a - b) / ((a + b) / 2) * 100; }

function detectDoubleTopBottom(pivots, curPrice) {
  const h = P(pivots, 'H'), l = P(pivots, 'L');
  const result = [];
  if (h.length >= 2 && l.length >= 1) {
    const d = diffPct(h[h.length - 1], h[h.length - 2]);
    if (d <= 3) {
      const neck = l[l.length - 1];
      const height = (h[h.length - 1] + h[h.length - 2]) / 2 - neck;
      const target = neck - height;
      result.push({ n: 'Double Top', d: 'bearish', c: Math.round(Math.max(55, 92 - d * 10)), tp: target, em: '🔴', desc: `Two peaks at ${fmtPrice((h[h.length-1]+h[h.length-2])/2)}` });
    }
  }
  if (l.length >= 2 && h.length >= 1) {
    const d = diffPct(l[l.length - 1], l[l.length - 2]);
    if (d <= 3) {
      const neck = h[h.length - 1];
      const height = neck - (l[l.length - 1] + l[l.length - 2]) / 2;
      const target = neck + height;
      result.push({ n: 'Double Bottom', d: 'bullish', c: Math.round(Math.max(55, 92 - d * 10)), tp: target, em: '🟢', desc: `Two troughs at ${fmtPrice((l[l.length-1]+l[l.length-2])/2)}` });
    }
  }
  return result;
}

function detectTripleTopBottom(pivots) {
  const h = P(pivots, 'H'), l = P(pivots, 'L');
  const result = [];
  if (h.length >= 3) {
    const h3 = h.slice(-3);
    const maxD = Math.max(diffPct(h3[0], h3[1]), diffPct(h3[1], h3[2]), diffPct(h3[0], h3[2]));
    if (maxD <= 5) result.push({ n: 'Triple Top', d: 'bearish', c: Math.round(Math.max(60, 95 - maxD * 7)), em: '🔴', desc: `Three peaks near ${fmtPrice(avg(h3))}` });
  }
  if (l.length >= 3) {
    const l3 = l.slice(-3);
    const maxD = Math.max(diffPct(l3[0], l3[1]), diffPct(l3[1], l3[2]), diffPct(l3[0], l3[2]));
    if (maxD <= 5) result.push({ n: 'Triple Bottom', d: 'bullish', c: Math.round(Math.max(60, 95 - maxD * 7)), em: '🟢', desc: `Three troughs near ${fmtPrice(avg(l3))}` });
  }
  return result;
}

function detectHS(pivots) {
  if (pivots.length < 5) return [];
  const last = pivots.slice(-5);
  const types = last.map(p => p.t);
  const prices = last.map(p => p.p);
  if (types.join('') !== 'HLHLH') return [];
  if (prices[2] <= prices[0] || prices[2] <= prices[4]) return [];
  const shoulderDiff = diffPct(prices[0], prices[4]);
  if (shoulderDiff > 8) return [];
  const leftSym = diffPct(prices[0], prices[4]);
  const conf = Math.round(Math.max(55, 90 - leftSym * 3));
  const neck = (prices[1] + prices[3]) / 2;
  const target = neck - (prices[2] - neck);
  return [{ n: 'Head & Shoulders', d: 'bearish', c: conf, tp: target, em: '🔴', desc: `Head at ${fmtPrice(prices[2])}, neckline ${fmtPrice(neck)}` }];
}

function detectIHS(pivots) {
  if (pivots.length < 5) return [];
  const last = pivots.slice(-5);
  const types = last.map(p => p.t);
  const prices = last.map(p => p.p);
  if (types.join('') !== 'LHLHL') return [];
  if (prices[2] >= prices[0] || prices[2] >= prices[4]) return [];
  const shoulderDiff = diffPct(prices[0], prices[4]);
  if (shoulderDiff > 8) return [];
  const conf = Math.round(Math.max(55, 90 - shoulderDiff * 3));
  const neck = (prices[1] + prices[3]) / 2;
  const target = neck + (neck - prices[2]);
  return [{ n: 'Inverse H&S', d: 'bullish', c: conf, tp: target, em: '🟢', desc: `Head at ${fmtPrice(prices[2])}, neckline ${fmtPrice(neck)}` }];
}

function detectTriangles(pivots, curPrice) {
  if (pivots.length < 6) return [];
  const recent = pivots.slice(-8);
  const highs = recent.filter(p => p.t === 'H').map(p => p.p);
  const lows = recent.filter(p => p.t === 'L').map(p => p.p);
  const result = [];
  if (highs.length >= 3 && lows.length >= 3) {
    const hTrend = highs[highs.length - 1] / highs[0];
    const lTrend = lows[lows.length - 1] / lows[0];
    const hSlope = (highs[highs.length - 1] - highs[0]) / highs.length;
    const lSlope = (lows[lows.length - 1] - lows[0]) / lows.length;
    const width = highs[0] - lows[0];
    const curWidth = highs[highs.length - 1] - lows[lows.length - 1];
    if (curWidth < width * 0.7 && curWidth > 0) {
      const converging = curWidth / width;
      if (Math.abs(hSlope) < 0.5 * Math.abs(lSlope) && lSlope > 0) {
        const breakDir = curPrice > highs[highs.length - 1] ? 'bullish' : curPrice < lows[lows.length - 1] ? 'bearish' : 'neutral';
        result.push({ n: 'Asc Triangle', d: breakDir, c: Math.round(65 + (1 - converging) * 20), tp: breakDir === 'bullish' ? curPrice + width : curPrice - width, em: breakDir === 'bullish' ? '🟢' : '🔴', desc: `Higher lows, horiz resist ${fmtPrice(highs[highs.length-1])}` });
      } else if (Math.abs(lSlope) < 0.5 * Math.abs(hSlope) && hSlope < 0) {
        const breakDir = curPrice > highs[highs.length - 1] ? 'bullish' : curPrice < lows[lows.length - 1] ? 'bearish' : 'neutral';
        result.push({ n: 'Desc Triangle', d: breakDir, c: Math.round(65 + (1 - converging) * 20), tp: breakDir === 'bearish' ? curPrice - width : curPrice + width, em: breakDir === 'bullish' ? '🟢' : '🔴', desc: `Lower highs, horiz support ${fmtPrice(lows[lows.length-1])}` });
      } else if (hSlope < 0 && lSlope > 0) {
        const breakDir = curPrice > highs[highs.length - 1] ? 'bullish' : curPrice < lows[lows.length - 1] ? 'bearish' : 'neutral';
        result.push({ n: 'Sym Triangle', d: breakDir, c: Math.round(60 + (1 - converging) * 25), tp: breakDir === 'bullish' ? curPrice + width : curPrice - width, em: breakDir === 'bullish' ? '🟢' : '🔴', desc: `Converging trendlines near apex` });
      }
    }
  }
  if (highs.length >= 3 && lows.length >= 3) {
    const hSlope = (highs[highs.length - 1] - highs[0]) / highs[0] * 100;
    const lSlope = (lows[lows.length - 1] - lows[0]) / lows[0] * 100;
    const hRange = Math.max(...highs) / Math.min(...highs) - 1;
    const lRange = Math.max(...lows) / Math.min(...lows) - 1;
    if (hSlope < 0 && lSlope < 0 && hRange < 0.15 && lRange < 0.15 && Math.abs(hSlope) > 0.3 && Math.abs(lSlope) > 0.3) {
      const converging = Math.abs(hSlope - lSlope) / Math.max(Math.abs(hSlope), Math.abs(lSlope));
      result.push({ n: 'Falling Wedge', d: 'bullish', c: Math.round(65 + (1 - converging) * 20), em: '🟢', desc: `Converging lower highs/lows` });
    }
    if (hSlope > 0 && lSlope > 0 && hRange < 0.15 && lRange < 0.15 && Math.abs(hSlope) > 0.3 && Math.abs(lSlope) > 0.3) {
      const converging = Math.abs(hSlope - lSlope) / Math.max(Math.abs(hSlope), Math.abs(lSlope));
      result.push({ n: 'Rising Wedge', d: 'bearish', c: Math.round(65 + (1 - converging) * 20), em: '🔴', desc: `Converging higher highs/lows` });
    }
  }
  return result;
}

function detectFlagsPennants(closes) {
  const result = [];
  if (closes.length < 15) return result;
  for (let i = Math.max(0, closes.length - 20); i < closes.length - 5; i++) {
    const poleMove = (closes[i + 3] - closes[i]) / closes[i] * 100;
    if (Math.abs(poleMove) > 8) {
      const consolidation = closes.slice(i + 4, i + 4 + Math.min(8, closes.length - i - 4));
      if (consolidation.length < 3) continue;
      const consolAvg = avg(consolidation);
      const consolRange = Math.max(...consolidation) / Math.min(...consolidation) - 1;
      if (consolRange > 0.15) continue;
      if (poleMove > 8 && consolAvg < closes[i + 3] * 1.02) {
        const width = Math.max(...consolidation) - Math.min(...consolidation);
        const pennant = width / consolAvg < 0.05;
        result.push({ n: pennant ? 'Bull Pennant' : 'Bull Flag', d: 'bullish', c: 70 + (consolRange < 0.05 ? 15 : 0), tp: closes[i + 3] + poleMove / 100 * closes[i + 3], em: '🟢', desc: `Pole ${poleMove.toFixed(0)}%, ${pennant ? 'pennant' : 'flag'} consolidation` });
        break;
      }
      if (poleMove < -8 && consolAvg > closes[i + 3] * 0.98) {
        const width = Math.max(...consolidation) - Math.min(...consolidation);
        const pennant = width / consolAvg < 0.05;
        result.push({ n: pennant ? 'Bear Pennant' : 'Bear Flag', d: 'bearish', c: 70 + (consolRange < 0.05 ? 15 : 0), tp: closes[i + 3] - Math.abs(poleMove) / 100 * closes[i + 3], em: '🔴', desc: `Pole ${Math.abs(poleMove).toFixed(0)}%, ${pennant ? 'pennant' : 'flag'} consolidation` });
        break;
      }
    }
  }
  return result;
}

function detectCupHandle(closes) {
  if (closes.length < 30) return [];
  const lookback = Math.min(60, closes.length);
  const seg = closes.slice(-lookback);
  const mid = Math.floor(seg.length / 2);
  const left = seg.slice(0, mid);
  const right = seg.slice(mid);
  const leftPeak = left[0], leftMin = Math.min(...left);
  const rightMin = Math.min(...right), rightPeak = right[right.length - 1];
  const cupLeft = (leftPeak - leftMin) / leftPeak;
  const cupRight = (rightPeak - rightMin) / rightPeak;
  if (cupLeft > 0.05 && cupRight > 0.05 && Math.abs(cupLeft - cupRight) < 0.5 * Math.max(cupLeft, cupRight)) {
    const handle = right.slice(-Math.min(10, right.length));
    if (handle.length >= 5) {
      const handleDrop = (handle[0] - Math.min(...handle)) / handle[0];
      if (handleDrop < 0.5 * cupLeft && handleDrop > 0) {
        const cupDepth = leftPeak - leftMin;
        return [{ n: 'Cup & Handle', d: 'bullish', c: 72, tp: rightPeak + cupDepth * 0.5, em: '🟢', desc: `U-shape cup, shallow handle` }];
      }
    }
    return [{ n: 'Rounding Bottom', d: 'bullish', c: 65, tp: leftPeak + (leftPeak - leftMin) * 0.3, em: '🟢', desc: `Gradual U-shaped recovery` }];
  }
  return [];
}

function detectVPatterns(closes) {
  const result = [];
  if (closes.length < 10) return result;
  const last = closes.slice(-10);
  const mid = Math.floor(last.length / 2);
  const firstHalf = last.slice(0, mid);
  const secondHalf = last.slice(mid);
  const fhDir = (firstHalf[firstHalf.length - 1] - firstHalf[0]) / firstHalf[0] * 100;
  const shDir = (secondHalf[secondHalf.length - 1] - secondHalf[0]) / secondHalf[0] * 100;
  if (fhDir > 10 && shDir < -8) result.push({ n: 'V-Top', d: 'bearish', c: 68, em: '🔴', desc: `Sharp up ${fhDir.toFixed(0)}% then down ${Math.abs(shDir).toFixed(0)}%` });
  if (fhDir < -10 && shDir > 8) result.push({ n: 'V-Bottom', d: 'bullish', c: 68, em: '🟢', desc: `Sharp down ${Math.abs(fhDir).toFixed(0)}% then up ${shDir.toFixed(0)}%` });
  return result;
}

function detectBreakouts(candles) {
  const closes = candles.map(c => c.c);
  const highs = candles.map(c => c.h);
  const lows = candles.map(c => c.l);
  const result = [];
  if (closes.length < 10) return result;
  const recent = Math.min(30, Math.floor(closes.length / 3));
  const lookbackHighs = highs.slice(-recent - 1, -1);
  const lookbackLows = lows.slice(-recent - 1, -1);
  const maxH = Math.max(...lookbackHighs);
  const minL = Math.min(...lookbackLows);
  const cur = closes[closes.length - 1];
  if (cur > maxH * 1.02) result.push({ n: 'Resistance Breakout', d: 'bullish', c: Math.round(65 + (cur / maxH - 1) * 200), tp: cur * 1.05, em: '🟢', desc: `Broke above ${fmtPrice(maxH)}` });
  if (cur < minL * 0.98) result.push({ n: 'Support Breakdown', d: 'bearish', c: Math.round(65 + (minL / cur - 1) * 200), tp: cur * 0.95, em: '🔴', desc: `Broke below ${fmtPrice(minL)}` });
  return result;
}

function detectCandlestick(candles) {
  if (candles.length < 3) return [];
  const result = [];
  const lst = candles[candles.length - 1];
  const prv = candles.length >= 2 ? candles[candles.length - 2] : null;
  const prv2 = candles.length >= 3 ? candles[candles.length - 3] : null;
  const body = Math.abs(lst.c - lst.o);
  const range = lst.h - lst.l;
  const uWick = lst.h - Math.max(lst.c, lst.o);
  const lWick = Math.min(lst.c, lst.o) - lst.l;
  const bodyR = range > 0 ? body / range : 1;
  if (bodyR < 0.1 && range > 0) result.push({ n: 'Doji', d: 'neutral', c: 60, em: '⚪', desc: 'Open/close nearly equal' });
  if (lWick > body * 2 && uWick < body * 0.3 && body > 0) result.push({ n: 'Hammer', d: 'bullish', c: 70, em: '🟢', desc: 'Long lower wick, small body' });
  if (uWick > body * 2 && lWick < body * 0.3 && body > 0) result.push({ n: 'Shooting Star', d: 'bearish', c: 70, em: '🔴', desc: 'Long upper wick, small body' });
  if (prv) {
    const prvBody = Math.abs(prv.c - prv.o);
    const curBull = lst.c > lst.o, curBear = lst.c < lst.o;
    const prvBull = prv.c > prv.o, prvBear = prv.c < prv.o;
    if (prvBear && curBull && lst.o < prv.c && lst.c > prv.o) result.push({ n: 'Bullish Engulfing', d: 'bullish', c: 75, tp: lst.c + body * 0.5, em: '🟢', desc: 'Bull candle engulfs previous bear' });
    if (prvBull && curBear && lst.o > prv.c && lst.c < prv.o) result.push({ n: 'Bearish Engulfing', d: 'bearish', c: 75, tp: lst.c - body * 0.5, em: '🔴', desc: 'Bear candle engulfs previous bull' });
    const pct1 = (lst.c - prv.o) / prv.o * 100;
    const pct0 = (prv.c - prv.o) / prv.o * 100;
    if (prvBear && curBull && pct1 > 0 && pct0 < 0 && (lst.c - prv.o) / Math.abs(prv.c - prv.o) > 0.5) result.push({ n: 'Piercing Line', d: 'bullish', c: 68, em: '🟢', desc: 'Bull closes >50% into bear body' });
    if (prvBull && curBear && pct1 < 0 && pct0 > 0 && (prv.c - lst.c) / Math.abs(prv.c - prv.o) > 0.5) result.push({ n: 'Dark Cloud Cover', d: 'bearish', c: 68, em: '🔴', desc: 'Bear closes >50% into bull body' });
  }
  if (prv && prv2) {
    const p2Body = Math.abs(prv2.c - prv2.o);
    const p1Body = Math.abs(prv.c - prv.o);
    const p0Body = body;
    const p2Range = prv2.h - prv2.l;
    const p1Range = prv.h - prv.l;
    const p0Range = range;
    const p2BodyR = p2Range > 0 ? p2Body / p2Range : 1;
    const p1BodyR = p1Range > 0 ? p1Body / p1Range : 1;
    const p0BodyR = p0Range > 0 ? p0Body / p0Range : 1;
    const p2Bear = prv2.c < prv2.o, p0Bull = lst.c > lst.o;
    const p2Bull = prv2.c > prv2.o, p0Bear = lst.c < lst.o;
    if (p2Bear && p1BodyR < 0.2 && p0Bull && p0BodyR > 0.5) result.push({ n: 'Morning Star', d: 'bullish', c: 78, tp: lst.c + body, em: '🟢', desc: 'Bear → doji → bull reversal' });
    if (p2Bull && p1BodyR < 0.2 && p0Bear && p0BodyR > 0.5) result.push({ n: 'Evening Star', d: 'bearish', c: 78, tp: lst.c - body, em: '🔴', desc: 'Bull → doji → bear reversal' });
  }
  return result;
}

function detectAllPatterns(candles, timeframe) {
  if (!candles || candles.length < 5) return [];
  const closes = candles.map(c => c.c);
  const highs = candles.map(c => c.h);
  const lows = candles.map(c => c.l);
  const curPrice = closes[closes.length - 1];
  const pct = SWING_THRESHOLD[timeframe] || 3;
  const pivots = findSwingPoints(candles, pct);
  const nd = parseInt(timeframe, 10);
  const minCandles = (nd) => nd >= 90 ? 20 : nd >= 30 ? 15 : nd >= 7 ? 8 : 5;
  const mc = minCandles(nd);
  let all = [];
  if (candles.length >= mc + 5) {
    try {
      all = all.concat(detectDoubleTopBottom(pivots, curPrice));
      all = all.concat(detectTripleTopBottom(pivots));
      all = all.concat(detectHS(pivots));
      all = all.concat(detectIHS(pivots));
    } catch (e) {}
  }
  if (candles.length >= Math.max(mc, 20)) {
    try {
      all = all.concat(detectTriangles(pivots, curPrice));
    } catch (e) {}
  }
  if (candles.length >= 10) {
    try {
      all = all.concat(detectFlagsPennants(closes));
      all = all.concat(detectVPatterns(closes));
      all = all.concat(detectBreakouts(candles));
    } catch (e) {}
  }
  if (candles.length >= 30) {
    try {
      all = all.concat(detectCupHandle(closes));
    } catch (e) {}
  }
  try {
    all = all.concat(detectCandlestick(candles));
  } catch (e) {}
  all.sort((a, b) => (b.c || 0) - (a.c || 0));
  all.forEach(p => {
    if (p.tp != null) p.tpStr = fmtPrice(p.tp);
  });
  return all;
}

function renderPatterns(patterns) {
  lastRenderedPatterns = patterns || [];
  const container = $('patternsGrid');
  if (!container) return;
  const filtered = applyPatternFilter(lastRenderedPatterns);
  if (!lastRenderedPatterns.length) {
    container.innerHTML = '<div class="pattern-empty">No significant patterns detected on current timeframe</div>';
    $('patternCount').textContent = '0';
    return;
  }
  $('patternCount').textContent = filtered.length + (filtered.length !== lastRenderedPatterns.length ? ` / ${lastRenderedPatterns.length}` : '');
  if (!filtered.length) {
    container.innerHTML = '<div class="pattern-empty">No patterns match current filter</div>';
    return;
  }
  container.innerHTML = filtered.map(p => {
    const dirClass = p.d === 'bullish' ? 'bullish' : p.d === 'bearish' ? 'bearish' : 'neutral';
    const dirArrow = p.d === 'bullish' ? '↑' : p.d === 'bearish' ? '↓' : '→';
    const key = p.n + '|' + p.d;
    const isHL = highlightedPatternKey === key;
    const watching = isWatched(p);
    return `<div class="pattern-card ${dirClass} ${isHL ? 'highlighted' : ''}" data-pkey="${key}">
      <button class="pattern-card-watch ${watching ? 'watching' : ''}" data-watch="${key}" title="${watching ? 'Stop watching' : 'Watch this pattern'}">${watching ? '✓' : '👁'}</button>
      <div class="pattern-emoji">${p.em || '📊'}</div>
      <div class="pattern-name">${p.n}</div>
      <div class="pattern-confidence"><span class="pattern-conf-val">${p.c}%</span> <span class="pattern-dir ${dirClass}">${dirArrow}</span></div>
      <div class="pattern-desc">${p.desc || ''}</div>
      ${p.tpStr ? `<div class="pattern-target">Target: ${p.tpStr}</div>` : ''}
    </div>`;
  }).join('');
  container.querySelectorAll('.pattern-card').forEach(card => {
    card.addEventListener('click', e => {
      if (e.target.classList.contains('pattern-card-watch')) return;
      const key = card.dataset.pkey;
      const p = filtered.find(x => (x.n + '|' + x.d) === key);
      if (p) setPatternHighlight(p);
    });
  });
  container.querySelectorAll('.pattern-card-watch').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const key = btn.dataset.watch;
      const p = filtered.find(x => (x.n + '|' + x.d) === key);
      if (p) toggleWatch(p);
    });
  });
}

// ===== MULTI-TIMEFRAME ANALYSIS =====
async function fetchAllMtfData() {
  const tfs = ['7', '30', '90', '180', '365'];
  const results = {};
  await Promise.all(tfs.map(async tf => {
    try {
      const ohlc = await fetchBTCOhlc(tf);
      results[tf] = { ohlc, patterns: ohlc && ohlc.length > 5 ? detectAllPatterns(ohlc, tf) : [] };
    } catch (e) { results[tf] = { ohlc: null, patterns: [] }; }
  }));
  return results;
}
function calcMtfScore(patterns) {
  let bullScore = 0, bearScore = 0;
  for (const p of patterns) {
    const w = (p.c || 50) / 100;
    if (p.d === 'bullish') bullScore += w;
    else if (p.d === 'bearish') bearScore += w;
  }
  const total = bullScore + bearScore;
  if (total === 0) return { direction: 'neutral', score: 50, bull: 0, bear: 0 };
  const bullPct = bullScore / total;
  let direction = 'neutral', score = 50;
  if (bullPct >= 0.6) { direction = 'bullish'; score = 50 + (bullPct - 0.6) * 125; }
  else if (bullPct <= 0.4) { direction = 'bearish'; score = 50 - (0.4 - bullPct) * 125; }
  else { direction = 'neutral'; score = 50; }
  return { direction, score: Math.round(clamp(score, 0, 100)), bull: patterns.filter(p => p.d === 'bullish').length, bear: patterns.filter(p => p.d === 'bearish').length };
}
function renderMtfConsensus(mtfData) {
  const tfs = ['7', '30', '90', '180', '365'];
  let totalScore = 0, totalCount = 0;
  for (const tf of tfs) {
    const data = mtfData[tf] || { patterns: [] };
    const s = calcMtfScore(data.patterns);
    const bullEl = $('mtf-bull-' + tf), bearEl = $('mtf-bear-' + tf);
    const bullCE = $('mtf-bullc-' + tf), bearCE = $('mtf-bearc-' + tf);
    const scoreEl = $('mtf-score-' + tf);
    if (bullEl) { bullEl.style.width = (s.bull / Math.max(1, s.bull + s.bear) * 100) + '%'; bullEl.style.flex = s.bull; }
    if (bearEl) { bearEl.style.width = (s.bear / Math.max(1, s.bull + s.bear) * 100) + '%'; bearEl.style.flex = s.bear; }
    if (bullCE) bullCE.textContent = '🟢' + s.bull;
    if (bearCE) bearCE.textContent = '🔴' + s.bear;
    if (scoreEl) {
      scoreEl.textContent = s.score + '%';
      scoreEl.className = 'mtf-score ' + s.direction;
    }
    if (s.bull + s.bear > 0) { totalScore += s.score; totalCount++; }
  }
  const overall = totalCount > 0 ? Math.round(totalScore / totalCount) : 50;
  const overallEl = $('mtfOverall');
  if (overallEl) {
    let dir = 'neutral';
    if (overall >= 60) dir = 'bullish';
    else if (overall <= 40) dir = 'bearish';
    overallEl.className = 'mtf-overall ' + dir;
    const arrows = dir === 'bullish' ? '↑ BULLISH' : dir === 'bearish' ? '↓ BEARISH' : '→ NEUTRAL';
    overallEl.textContent = `${overall}% · ${arrows}`;
  }
  const fillEl = $('mtfConsensusFill');
  if (fillEl) fillEl.style.width = overall + '%';
}

// ===== SUPPORT/RESISTANCE LEVELS =====
function findSRLevels(pivots, closes, currentPrice, maxLevels = 6) {
  if (!pivots || pivots.length < 3) return [];
  const highs = pivots.filter(p => p.t === 'H').map(p => ({ p: p.p, i: p.i, type: 'R' }));
  const lows = pivots.filter(p => p.t === 'L').map(p => ({ p: p.p, i: p.i, type: 'S' }));
  const cluster = (arr, tolerancePct) => {
    const clusters = [];
    for (const point of arr) {
      let merged = false;
      for (const c of clusters) {
        if (Math.abs(c.center - point.p) / c.center * 100 < tolerancePct) {
          c.points.push(point); c.center = avg(c.points.map(x => x.p));
          merged = true; break;
        }
      }
      if (!merged) clusters.push({ center: point.p, points: [point] });
    }
    return clusters.filter(c => c.points.length >= 2);
  };
  const tolerance = 2.5;
  const resClusters = cluster(highs, tolerance);
  const supClusters = cluster(lows, tolerance);
  const all = [];
  for (const c of resClusters) {
    all.push({ type: 'R', price: c.center, strength: c.points.length, points: c.points });
  }
  for (const c of supClusters) {
    all.push({ type: 'S', price: c.center, strength: c.points.length, points: c.points });
  }
  all.sort((a, b) => b.strength - a.strength);
  const closest = all.filter(l => Math.abs(l.price - currentPrice) / currentPrice < 0.15);
  return closest.slice(0, maxLevels).sort((a, b) => b.price - a.price);
}
function renderSRLevels(levels, currentPrice) {
  const grid = $('srGrid');
  if (!grid) return;
  if (!levels || !levels.length) {
    grid.innerHTML = '<div class="sr-empty">No levels detected yet</div>';
    return;
  }
  grid.innerHTML = levels.map(l => {
    const diff = ((l.price - currentPrice) / currentPrice) * 100;
    const dir = l.type === 'R' ? 'resistance' : 'support';
    const dots = Array.from({ length: 5 }, (_, i) => `<span class="sr-strength-dot ${i < l.strength ? 'filled' : ''}"></span>`).join('');
    const distClass = diff > 0 ? 'above' : 'below';
    const distSign = diff > 0 ? '+' : '';
    return `<div class="sr-card ${dir}">
      <div>
        <div class="sr-label">${l.type === 'R' ? '🔴 Resistance' : '🟢 Support'}</div>
        <div class="sr-price">${fmtPrice(l.price)}</div>
      </div>
      <div style="text-align:right">
        <div class="sr-distance ${distClass}">${distSign}${diff.toFixed(2)}%</div>
        <div class="sr-strength" title="Touch strength: ${l.strength}">${dots}</div>
      </div>
    </div>`;
  }).join('');
}

// ===== CANVAS PATTERN VISUALIZATION =====
let canvasOhlcData = null, canvasPatterns = null, canvasSRLevels = null;
function drawPatternCanvas(ohlc, patterns, srLevels, highlighted) {
  const canvas = $('patternCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);
  const W = rect.width, H = rect.height;
  ctx.fillStyle = getCssVar('--bg-panel');
  ctx.fillRect(0, 0, W, H);
  if (!ohlc || ohlc.length < 2) {
    ctx.fillStyle = getCssVar('--text-disabled'); ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('Awaiting data…', W / 2, H / 2);
    return;
  }
  const padL = 10, padR = 80, padT = 20, padB = 30;
  const cw = W - padL - padR, ch = H - padT - padB;
  const closes = ohlc.map(c => c.c);
  const highs = ohlc.map(c => c.h);
  const lows = ohlc.map(c => c.l);
  let minP = Math.min(...lows), maxP = Math.max(...highs);
  if (srLevels) for (const l of srLevels) { minP = Math.min(minP, l.price * 0.998); maxP = Math.max(maxP, l.price * 1.002); }
  const pRange = maxP - minP;
  minP -= pRange * 0.05; maxP += pRange * 0.05;
  const yOf = p => padT + (1 - (p - minP) / (maxP - minP)) * ch;
  const xOf = i => padL + (i / (ohlc.length - 1)) * cw;
  ctx.strokeStyle = getCssVar('--grid-color'); ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = padT + (i / 4) * ch;
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + cw, y); ctx.stroke();
    ctx.fillStyle = getCssVar('--text-muted'); ctx.font = '10px monospace'; ctx.textAlign = 'right';
    const p = maxP - (i / 4) * (maxP - minP);
    ctx.fillText('$' + p.toFixed(0), padL + cw + 75, y + 3);
  }
  if (srLevels) {
    ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
    for (const l of srLevels) {
      const y = yOf(l.price);
      ctx.strokeStyle = l.type === 'R' ? getCssVar('--red-alpha-40') : getCssVar('--green-alpha-40');
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + cw, y); ctx.stroke();
      ctx.fillStyle = l.type === 'R' ? getCssVar('--red-soft') : getCssVar('--green-soft');
      ctx.font = 'bold 9px monospace'; ctx.textAlign = 'left';
      ctx.fillText((l.type === 'R' ? 'R ' : 'S ') + fmtPrice(l.price), padL + cw + 4, y - 2);
    }
    ctx.setLineDash([]);
  }
  const grad = ctx.createLinearGradient(0, padT, 0, padT + ch);
  grad.addColorStop(0, getCssVar('--accent-alpha-25'));
  grad.addColorStop(1, getCssVar('--accent-alpha-2'));
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(xOf(0), yOf(closes[0]));
  for (let i = 0; i < closes.length; i++) ctx.lineTo(xOf(i), yOf(closes[i]));
  ctx.lineTo(xOf(closes.length - 1), padT + ch);
  ctx.lineTo(xOf(0), padT + ch);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = getCssVar('--accent'); ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i < closes.length; i++) {
    const x = xOf(i), y = yOf(closes[i]);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
  if (patterns && patterns.length) {
    for (const p of patterns) {
      const isHL = highlighted && p.n === highlighted.n;
      ctx.strokeStyle = p.d === 'bullish' ? (isHL ? getCssVar('--green') : getCssVar('--green-alpha-40')) :
                        p.d === 'bearish' ? (isHL ? getCssVar('--red') : getCssVar('--red-alpha-40')) :
                        (isHL ? getCssVar('--orange') : getCssVar('--orange-alpha-30'));
      ctx.lineWidth = isHL ? 2.5 : 1.2;
      const startI = Math.max(0, ohlc.length - 30);
      const endI = ohlc.length - 1;
      const x1 = xOf(startI), y1 = yOf(Math.max(...highs.slice(startI)));
      const x2 = xOf(endI), y2 = yOf(Math.max(...highs.slice(startI)));
      if (p.n && p.n.includes('Double Top')) {
        const topY = yOf(Math.max(...closes.slice(-15)));
        const troughY = yOf(Math.min(...closes.slice(-25, -15)));
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(xOf(endI - 15), topY); ctx.lineTo(xOf(endI - 5), topY); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(xOf(endI - 10), troughY); ctx.lineTo(xOf(endI), troughY); ctx.stroke();
        ctx.setLineDash([]);
      } else if (p.n && p.n.includes('Double Bottom')) {
        const botY = yOf(Math.min(...closes.slice(-15)));
        const peakY = yOf(Math.max(...closes.slice(-25, -15)));
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(xOf(endI - 15), botY); ctx.lineTo(xOf(endI - 5), botY); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(xOf(endI - 10), peakY); ctx.lineTo(xOf(endI), peakY); ctx.stroke();
        ctx.setLineDash([]);
      } else if (p.n && (p.n.includes('Triangle') || p.n.includes('Wedge'))) {
        ctx.setLineDash([2, 2]);
        ctx.beginPath(); ctx.moveTo(xOf(endI - 20), yOf(Math.max(...highs.slice(-20, -10))));
        ctx.lineTo(xOf(endI - 2), yOf(closes[endI - 2] + (maxP - minP) * 0.02)); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(xOf(endI - 20), yOf(Math.min(...lows.slice(-20, -10))));
        ctx.lineTo(xOf(endI - 2), yOf(closes[endI - 2] - (maxP - minP) * 0.02)); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }
  const lastX = xOf(closes.length - 1), lastY = yOf(closes[closes.length - 1]);
  ctx.fillStyle = getCssVar('--accent');
  ctx.beginPath(); ctx.arc(lastX, lastY, 4, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = getCssVar('--accent'); ctx.lineWidth = 1.5;
  ctx.setLineDash([2, 4]);
  ctx.beginPath(); ctx.moveTo(lastX, padT); ctx.lineTo(lastX, padT + ch); ctx.stroke();
  ctx.setLineDash([]);
  const lastDate = new Date(ohlc[ohlc.length - 1].t);
  const dateStr = lastDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  ctx.fillStyle = getCssVar('--accent'); ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'right';
  ctx.fillText(fmtPrice(closes[closes.length - 1]), padL + cw - 6, padT + 14);
  ctx.fillStyle = getCssVar('--text-muted'); ctx.font = '9px monospace'; ctx.textAlign = 'center';
  ctx.fillText(dateStr, lastX, padT + ch + 14);
  const firstDate = new Date(ohlc[0].t);
  const firstStr = firstDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  ctx.fillText(firstStr, padL, padT + ch + 14);
}

// ===== PATTERN FILTERING / SORTING =====
let patternFilter = 'all', patternSort = 'confidence', patternMinConf = 0, highlightedPatternKey = null, lastRenderedPatterns = [], lastOhlcForCanvas = null, lastSRForCanvas = null, lastCurrentPrice = null;
function setupPatternControls() {
  document.querySelectorAll('.pf-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.pf-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      patternFilter = btn.dataset.filter;
      rerenderPatterns();
    });
  });
  const sortSel = $('patternSort');
  if (sortSel) sortSel.addEventListener('change', () => { patternSort = sortSel.value; rerenderPatterns(); });
  const confSlider = $('patternMinConf');
  const confVal = $('patternMinConfVal');
  if (confSlider && confVal) {
    confSlider.addEventListener('input', () => {
      patternMinConf = parseInt(confSlider.value, 10);
      confVal.textContent = patternMinConf;
      rerenderPatterns();
    });
  }
}
function rerenderPatterns() { renderPatterns(lastRenderedPatterns); }
function applyPatternFilter(patterns) {
  let filtered = patterns.filter(p => {
    if (patternFilter !== 'all' && p.d !== patternFilter) return false;
    if ((p.c || 0) < patternMinConf) return false;
    return true;
  });
  if (patternSort === 'confidence') filtered.sort((a, b) => (b.c || 0) - (a.c || 0));
  else if (patternSort === 'name') filtered.sort((a, b) => a.n.localeCompare(b.n));
  else if (patternSort === 'direction') filtered.sort((a, b) => a.d.localeCompare(b.d));
  return filtered;
}
function setPatternHighlight(pattern) {
  highlightedPatternKey = pattern ? pattern.n + '|' + pattern.d : null;
  drawPatternCanvas(lastOhlcForCanvas, lastRenderedPatterns, lastSRForCanvas, lastCurrentPrice);
  document.querySelectorAll('.pattern-card').forEach(card => {
    if (highlightedPatternKey && card.dataset.pkey === highlightedPatternKey) card.classList.add('highlighted');
    else card.classList.remove('highlighted');
  });
}

// ===== WATCHED PATTERNS =====
let watchedPatterns = [];
function loadWatched() { try { watchedPatterns = JSON.parse(localStorage.getItem('btc_watched') || '[]'); } catch { watchedPatterns = []; } }
function saveWatched() { localStorage.setItem('btc_watched', JSON.stringify(watchedPatterns)); }
function isWatched(pattern) { return watchedPatterns.some(w => w.n === pattern.n && w.d === pattern.d); }
function toggleWatch(pattern) {
  const idx = watchedPatterns.findIndex(w => w.n === pattern.n && w.d === pattern.d);
  if (idx >= 0) watchedPatterns.splice(idx, 1);
  else { watchedPatterns.push({ n: pattern.n, d: pattern.d, added: Date.now() }); showToast('neutral', '👁 Watching', `Tracking ${pattern.n}`); }
  saveWatched(); rerenderPatterns();
}

// ===== PATTERN HISTORY & ACCURACY =====
function loadPatternHistory() { try { return JSON.parse(localStorage.getItem('btc_pattern_history') || '[]'); } catch { return []; } }
function savePatternHistory(h) { localStorage.setItem('btc_pattern_history', JSON.stringify(h.slice(-200))); }
function recordPatterns(patterns, price) {
  let h = loadPatternHistory();
  const now = Date.now();
  for (const p of patterns) {
    if ((p.c || 0) < 70) continue;
    const key = p.n + '|' + p.d;
    if (h.some(e => e.key === key && e.t === now)) continue;
    h.push({ key, n: p.n, d: p.d, c: p.c, t: now, price, tp: p.tp || null, status: 'pending' });
  }
  savePatternHistory(h);
}
function updatePatternOutcomes(currentPrice) {
  let h = loadPatternHistory();
  let changed = false;
  for (const e of h) {
    if (e.status !== 'pending') continue;
    const ageDays = (Date.now() - e.t) / 86400000;
    if (ageDays < 1) continue;
    if (e.tp != null) {
      if (e.d === 'bullish' && currentPrice >= e.tp) { e.status = 'hit'; e.resolvedAt = Date.now(); e.resolvedPrice = currentPrice; changed = true; }
      else if (e.d === 'bearish' && currentPrice <= e.tp) { e.status = 'hit'; e.resolvedAt = Date.now(); e.resolvedPrice = currentPrice; changed = true; }
    }
    if (ageDays > 7) {
      if (e.status === 'pending') {
        const moved = (currentPrice - e.price) / e.price * 100;
        if (e.d === 'bullish' && moved > 1) { e.status = 'hit'; e.resolvedAt = Date.now(); e.resolvedPrice = currentPrice; changed = true; }
        else if (e.d === 'bearish' && moved < -1) { e.status = 'hit'; e.resolvedAt = Date.now(); e.resolvedPrice = currentPrice; changed = true; }
        else if (Math.abs(moved) > 3) { e.status = 'missed'; e.resolvedAt = Date.now(); e.resolvedPrice = currentPrice; changed = true; }
      }
    }
  }
  if (changed) savePatternHistory(h);
  return h;
}
function renderPatternStats() {
  const grid = $('statsGrid');
  if (!grid) return;
  const h = loadPatternHistory();
  if (!h.length) { grid.innerHTML = '<div class="stats-empty">Track record will accumulate after a few refreshes. High-confidence patterns (≥70%) are tracked automatically.</div>'; return; }
  const byPattern = {};
  for (const e of h) {
    if (!byPattern[e.n]) byPattern[e.n] = { hit: 0, miss: 0, pending: 0, total: 0 };
    byPattern[e.n][e.status === 'hit' ? 'hit' : e.status === 'missed' ? 'miss' : 'pending']++;
    byPattern[e.n].total++;
  }
  const sorted = Object.entries(byPattern).sort((a, b) => b[1].total - a[1].total);
  grid.innerHTML = sorted.map(([name, s]) => {
    const resolved = s.hit + s.miss;
    const acc = resolved > 0 ? Math.round((s.hit / resolved) * 100) : null;
    const accClass = acc == null ? 'mid' : acc >= 60 ? 'high' : acc >= 40 ? 'mid' : 'low';
    const accDisplay = acc == null ? '—' : acc + '%';
    return `<div class="stat-card">
      <div class="stat-name">${name}</div>
      <div class="stat-accuracy ${accClass}">${accDisplay}</div>
      <div class="stat-counts">${s.hit}✓ / ${s.miss}✗ / ${s.pending}⏳ (n=${s.total})</div>
    </div>`;
  }).join('');
}

// ===== SMART ALERTS =====
let alerts = [];
function loadAlerts() { try { alerts = JSON.parse(localStorage.getItem('btc_alerts') || '[]'); } catch { alerts = []; } }
function saveAlerts() { localStorage.setItem('btc_alerts', JSON.stringify(alerts)); }
function checkAlerts(patterns, price) {
  const now = Date.now();
  for (const alert of alerts) {
    if (!alert.enabled) continue;
    if (alert.lastFired && (now - alert.lastFired) < 300000) continue;
    for (const p of patterns) {
      if (alert.pattern !== 'any' && p.n !== alert.pattern) continue;
      if (alert.direction !== 'any' && p.d !== alert.direction) continue;
      if ((p.c || 0) < alert.minConf) continue;
      alert.lastFired = now;
      alert.lastPattern = p.n;
      const arrows = p.d === 'bullish' ? '🟢' : p.d === 'bearish' ? '🔴' : '⚪';
      const msg = `${p.n} (${p.c}% conf)${p.tp ? ' · Target: ' + p.tpStr : ''}`;
      showToast(p.d, `🔔 ${alert.name}`, msg);
      if (Notification.permission === 'granted') {
        try {
          new Notification(`🔔 ${alert.name}`, { body: msg, icon: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect fill="#f7931a" width="100" height="100" rx="20"/><text y=".8em" font-size="70" text-anchor="middle" x="50" fill="white" font-family="sans-serif">BTC</text></svg>') });
        } catch (e) {}
      }
      break;
    }
  }
  saveAlerts();
  renderAlerts();
}
function renderAlerts() {
  const list = $('alertsList');
  if (!list) return;
  if (!alerts.length) {
    list.innerHTML = '<div class="alerts-empty">No alerts configured. Click "+ New Alert" to get browser notifications when conditions are met.</div>';
    return;
  }
  list.innerHTML = alerts.map((a, i) => {
    const triggered = a.lastFired && (Date.now() - a.lastFired) < 600000;
    const cond = [
      a.pattern !== 'any' ? a.pattern : 'any pattern',
      a.direction !== 'any' ? a.direction : 'any dir',
      `≥${a.minConf}% conf`,
      a.timeframe !== 'any' ? `${a.timeframe}D` : 'any TF'
    ].join(' · ');
    const lastFiredStr = a.lastFired ? new Date(a.lastFired).toLocaleString() : 'Never';
    return `<div class="alert-card ${triggered ? 'triggered' : ''}">
      <div class="alert-info">
        <div class="alert-name">${a.name}</div>
        <div class="alert-conditions">${cond}</div>
        <div class="alert-status">${a.lastPattern ? 'Last: ' + a.lastPattern + ' at ' + new Date(a.lastFired).toLocaleTimeString() : 'Not yet triggered'}</div>
      </div>
      <div class="alert-actions">
        <button class="alert-toggle ${a.enabled ? '' : 'disabled'}" data-idx="${i}">${a.enabled ? 'ON' : 'OFF'}</button>
        <button class="alert-delete" data-idx="${i}">Delete</button>
      </div>
    </div>`;
  }).join('');
  list.querySelectorAll('.alert-toggle').forEach(b => b.addEventListener('click', () => {
    alerts[parseInt(b.dataset.idx, 10)].enabled = !alerts[parseInt(b.dataset.idx, 10)].enabled;
    saveAlerts(); renderAlerts();
  }));
  list.querySelectorAll('.alert-delete').forEach(b => b.addEventListener('click', () => {
    alerts.splice(parseInt(b.dataset.idx, 10), 1);
    saveAlerts(); renderAlerts();
  }));
}
function showAlertModal() {
  const m = $('alertModal'); if (!m) return;
  m.style.display = 'flex';
  $('alertName').value = '';
  $('alertPattern').value = 'any';
  $('alertDirection').value = 'any';
  $('alertConf').value = 60;
  $('alertConfVal').textContent = '60';
  $('alertTimeframe').value = 'any';
  setTimeout(() => $('alertName').focus(), 100);
}
function hideAlertModal() { const m = $('alertModal'); if (m) m.style.display = 'none'; }
function saveNewAlert() {
  const name = ($('alertName').value || '').trim() || 'Untitled Alert';
  alerts.push({
    name,
    pattern: $('alertPattern').value,
    direction: $('alertDirection').value,
    minConf: parseInt($('alertConf').value, 10),
    timeframe: $('alertTimeframe').value,
    enabled: true,
    created: Date.now(),
    lastFired: null
  });
  saveAlerts(); renderAlerts(); hideAlertModal();
  showToast('neutral', '✓ Alert saved', name);
}

// ===== TOAST NOTIFICATIONS =====
function showToast(type, title, msg) {
  const c = $('toastContainer'); if (!c) return;
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  const icon = type === 'bullish' ? '🟢' : type === 'bearish' ? '🔴' : '⚪';
  t.innerHTML = `<div class="toast-icon">${icon}</div><div class="toast-content"><div class="toast-title">${title}</div><div class="toast-msg">${msg}</div></div>`;
  c.appendChild(t);
  setTimeout(() => { t.style.animation = 'slideOut 0.3s ease-out forwards'; setTimeout(() => t.remove(), 300); }, 5000);
}

// ===== INDICATOR CORRELATION =====
function calcIndicatorCorrelation() {
  const h = JSON.parse(localStorage.getItem('btc_signal_history') || '[]');
  if (h.length < 3) return null;
  const last20 = h.slice(0, 20);
  const indicators = ['efv', 'harmonic', 'boiling', 'confluence', 'momentum', 'uvov', 'fng'];
  const indNames = { efv: 'EFV', harmonic: 'Harmonic', boiling: 'Boiling', confluence: 'Confluence', momentum: 'Momentum', uvov: 'UV-OV', fng: 'F&G' };
  const result = [];
  for (const ind of indicators) {
    let agree = 0, total = 0;
    for (const e of last20) {
      if (e[ind] == null) continue;
      const indBull = e[ind] < 40;
      const indBear = e[ind] > 60;
      const sigBull = e.signal === 'BUY';
      const sigBear = e.signal === 'SELL';
      if ((indBull && sigBull) || (indBear && sigBear) || (!indBull && !indBear)) agree++;
      total++;
    }
    const pct = total > 0 ? Math.round((agree / total) * 100) : 0;
    result.push({ name: indNames[ind], pct, ind });
  }
  return result.sort((a, b) => b.pct - a.pct);
}
function renderCorrelation() {
  const grid = $('corrGrid'); if (!grid) return;
  const data = calcIndicatorCorrelation();
  if (!data) { grid.innerHTML = '<div class="stats-empty" style="grid-column:1/-1">Need at least 3 signal history entries (refreshes accumulate this). Check back soon.</div>'; return; }
  grid.innerHTML = data.map(d => {
    let colorClass = 'mixed';
    if (d.pct >= 70) colorClass = 'bullish';
    else if (d.pct <= 40) colorClass = 'bearish';
    const emoji = d.pct >= 70 ? '🤝' : d.pct >= 50 ? '👍' : d.pct >= 30 ? '🤔' : '⚠️';
    return `<div class="corr-card">
      <div class="corr-emoji">${emoji}</div>
      <div class="corr-bar-wrap">
        <div class="corr-name">${d.name}</div>
        <div class="corr-bar"><div class="corr-bar-fill ${colorClass}" style="width:${d.pct}%"></div></div>
        <div class="corr-pct">${d.pct}% agreement with composite signal</div>
      </div>
    </div>`;
  }).join('');
}

// ===== HELP MODAL & KEYBOARD SHORTCUTS =====
function showHelpModal() {
  const existing = $('helpModal');
  if (existing) { existing.remove(); return; }
  const m = document.createElement('div');
  m.className = 'help-modal'; m.id = 'helpModal';
  m.innerHTML = `<div class="help-modal-content">
    <h3>⌨️ Keyboard Shortcuts</h3>
    <table>
      <tr><td><kbd>R</kbd></td><td>Refresh dashboard</td></tr>
      <tr><td><kbd>1</kbd>-<kbd>4</kbd></td><td>Switch timeframe (7D / 30D / 90D / 1Y)</td></tr>
      <tr><td><kbd>F</kbd></td><td>Toggle chart fullscreen</td></tr>
      <tr><td><kbd>?</kbd></td><td>Show / hide this help</td></tr>
      <tr><td><kbd>Esc</kbd></td><td>Close any open modal</td></tr>
    </table>
    <p style="margin-top:16px;color:#888;font-size:11px">Tip: Click any pattern card to highlight it on the pattern map. Watch patterns with the 👁 button to track them.</p>
  </div>`;
  document.body.appendChild(m);
  m.addEventListener('click', e => { if (e.target === m) m.remove(); });
}
function setupKeyboardShortcuts() {
  document.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
    if (e.key === 'r' || e.key === 'R') { refreshDashboard(); }
    else if (e.key === '1') { currentTimeframe = '7'; renderTimeframeSelector(); refreshDashboard(); }
    else if (e.key === '2') { currentTimeframe = '30'; renderTimeframeSelector(); refreshDashboard(); }
    else if (e.key === '3') { currentTimeframe = '90'; renderTimeframeSelector(); refreshDashboard(); }
    else if (e.key === '4') { currentTimeframe = '365'; renderTimeframeSelector(); refreshDashboard(); }
    else if (e.key === 'f' || e.key === 'F') { $('fullscreenBtn')?.click(); }
    else if (e.key === '?' || e.key === '/') { showHelpModal(); }
    else if (e.key === 'Escape') {
      const hm = $('helpModal'); if (hm) hm.remove();
      const am = $('alertModal'); if (am) am.style.display = 'none';
    }
  });
}

// ===== INIT =====
if (window.location.protocol === 'file:') {
  console.log('%c✓ Running on file:// with CORS-friendly APIs', 'font-size:13px;font-weight:bold;color:#00ff88');
  console.log('%cData sources: Binance (OHLC), CoinPaprika (price/global), Mempool.space (chain), Alternative.me (F&G)', 'font-size:11px;color:#888');
}

$('refreshBtn').addEventListener('click', refreshDashboard);
$('clearHistoryBtn').addEventListener('click', clearHistory);

const resetWeightsEl = $('resetWeightsBtn');
if (resetWeightsEl) resetWeightsEl.addEventListener('click', () => { saveWeights(resetWeights()); renderWeightsPanel(); });

// Fullscreen
$('fullscreenBtn').addEventListener('click', () => {
  const el = $('tvSection');
  if (el.requestFullscreen) el.requestFullscreen();
  else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  else if (el.msRequestFullscreen) el.msRequestFullscreen();
});

renderTimeframeSelector();
renderWeightsPanel();
renderHistory();
loadWatched();
loadAlerts();
renderAlerts();
renderPatternStats();
renderCorrelation();
setupPatternControls();
setupKeyboardShortcuts();

$('addAlertBtn')?.addEventListener('click', showAlertModal);
$('alertModalClose')?.addEventListener('click', hideAlertModal);
$('alertCancelBtn')?.addEventListener('click', hideAlertModal);
$('alertSaveBtn')?.addEventListener('click', saveNewAlert);
$('alertConf')?.addEventListener('input', e => { $('alertConfVal').textContent = e.target.value; });
$('alertModal')?.addEventListener('click', e => { if (e.target.id === 'alertModal') hideAlertModal(); });

const kbdHint = document.createElement('div');
kbdHint.className = 'kbd-hint';
kbdHint.innerHTML = 'Press <kbd>?</kbd> for shortcuts';
kbdHint.addEventListener('click', showHelpModal);
document.body.appendChild(kbdHint);

window.addEventListener('resize', () => {
  if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(() => drawPatternCanvas(lastOhlcForCanvas, lastRenderedPatterns, lastSRForCanvas, lastCurrentPrice));
});

window.addEventListener('themechange', () => {
  initTradingView();
  if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(() => drawPatternCanvas(lastOhlcForCanvas, lastRenderedPatterns, lastSRForCanvas, lastCurrentPrice));
});

initThemeSwitcher();

if ('Notification' in window && Notification.permission === 'default') {
  setTimeout(() => Notification.requestPermission(), 3000);
}

initTradingView();

startAutoRefresh();
refreshDashboard();
