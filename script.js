// ===== CONFIG =====
const API = {
  PRICE: 'https://api.coinpaprika.com/v1/tickers/btc-bitcoin',
  BINANCE_TICKER: 'https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT',
  GLOBAL: 'https://api.coinpaprika.com/v1/global',
  BINANCE_KLINES: 'https://api.binance.com/api/v3/klines',
  HASH_RATE_3D: 'https://mempool.space/api/v1/mining/hashrate/3d',
  HASH_RATE_3M: 'https://mempool.space/api/v1/mining/hashrate/6m',
  MEMPOOL: 'https://mempool.space/api/mempool',
  USDT: 'https://api.coinpaprika.com/v1/tickers/usdt-tether',
  FOREX: 'https://open.er-api.com/v6/latest/USD',
  FRED: (series) => `/api/fred?series=${series}`,
  ONCHAIN: '/api/onchain',
  CHAIN_STATS: 'https://api.blockchain.info/stats',
  FEAR_GREED: 'https://api.alternative.me/fng/?limit=10',
  FUNDING_RATE: 'https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT',
  OPEN_INTEREST: 'https://fapi.binance.com/fapi/v1/openInterest?symbol=BTCUSDT',
  LS_RATIO: 'https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=1h&limit=1',
  TAKER_BS: 'https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=BTCUSDT&period=1h&limit=1',
};

const HALVINGS = [
  { date: new Date('2012-11-28T00:00:00Z'), label: '1st Halving' },
  { date: new Date('2016-07-09T00:00:00Z'), label: '2nd Halving' },
  { date: new Date('2020-05-11T00:00:00Z'), label: '3rd Halving' },
  { date: new Date('2024-04-20T00:00:00Z'), label: '4th Halving' },
];

const HALVING_ZONES = {
  PROFIT_START_WEEK: 45,
  PROFIT_END_WEEK: 85,
  DCA_START_WEEK: 140,
  CYCLE_TOTAL_WEEKS: 208,
};

const DEFAULT_WEIGHTS = {
  onchain: 35,
  cycleModels: 30,
  halvingMining: 20,
  macro: 15,
};

const WEIGHT_STORAGE_KEY = 'btc_cycle_weights_v2';
const HISTORY_STORAGE_KEY = 'btc_cycle_history_v2';
const THEME_STORAGE_KEY = 'btc_theme';
const ALERTS_STORAGE_KEY = 'btc_cycle_alerts';
const SLOW_TTL_MS = 15 * 60 * 1000;
const LIVE_REFRESH_MS = 60 * 1000;
const HISTORY_MIN_INTERVAL_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10000;

let autoRefreshTimer = null;
let lastVerdictAction = null;
let lastDashboardState = null;

const slowCache = {
  dailyCandles: { data: null, ts: 0 },
  weeklyCandles: { data: null, ts: 0 },
  onchain: { data: null, ts: 0 },
  hr3mFull: { data: null, ts: 0 },
  m2: { data: null, ts: 0 },
  fed: { data: null, ts: 0 },
  realYield: { data: null, ts: 0 },
  dxy: { data: null, ts: 0 },
  chainStats: { data: null, ts: 0 },
};

// ===== DOM & FORMAT HELPERS =====
function $(id) { return typeof document !== 'undefined' ? document.getElementById(id) : null; }
function clamp(v, mn, mx) { return Math.max(mn, Math.min(mx, v)); }
function round(v) { return Math.round(v); }
function sum(arr) { return arr && arr.length ? arr.reduce((a, b) => a + b, 0) : 0; }
function avg(arr) { return arr && arr.length ? sum(arr) / arr.length : 0; }
function stdDev(arr) {
  if (!arr || arr.length < 2) return 0;
  const m = avg(arr);
  return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / arr.length);
}
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
  return fetch(url, signal ? { ...options, signal } : options);
}

function fmtPrice(v, decimals = 0) {
  if (v == null || !isFinite(v)) return '—';
  return '$' + Number(v).toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fmtHash(v) {
  if (!v || !isFinite(v)) return '—';
  const h = Number(v);
  if (h > 1e9) return (h / 1e9).toFixed(1) + ' EH/s';
  if (h > 1e6) return (h / 1e6).toFixed(1) + ' PH/s';
  return h.toFixed(0) + ' GH/s';
}

function fmtCompact(v) {
  if (v == null || !isFinite(v)) return '—';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  return v.toFixed(0);
}

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}

function getCssVar(name) {
  if (typeof document === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function riskColorVar(risk) {
  if (risk <= 20) return getCssVar('--green');
  if (risk <= 40) return getCssVar('--teal');
  if (risk < 65) return getCssVar('--orange');
  if (risk < 80) return getCssVar('--accent');
  return getCssVar('--red');
}

function riskClass(risk) {
  if (risk <= 20) return 'bullish';
  if (risk <= 40) return 'bullish';
  if (risk < 65) return 'neutral';
  return 'bearish';
}

function lerpScore(val, points) {
  if (val == null || !isFinite(val)) return null;
  if (val <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    if (val <= x1) {
      const t = (val - x0) / (x1 - x0);
      return clamp(y0 + t * (y1 - y0), 0, 100);
    }
  }
  return points[points.length - 1][1];
}

// ===== THEME MANAGER =====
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
function applyThemeToDOM(mode) {
  if (mode === 'system' || !mode) {
    document.documentElement.setAttribute('data-theme', resolveSystemTheme());
  } else {
    document.documentElement.setAttribute('data-theme', mode);
  }
  updateThemeButtons(mode || 'system');
}
function setTheme(mode) {
  try {
    if (mode === 'system') localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch { /* ignore storage restrictions */ }
  applyThemeToDOM(mode);
  window.dispatchEvent(new CustomEvent('themechange', { detail: { mode: getCurrentTheme() } }));
}
function updateThemeButtons(activeMode) {
  const mode = activeMode || getStoredTheme() || 'system';
  document.querySelectorAll('.theme-btn').forEach(btn => {
    const isActive = btn.dataset.theme === mode;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });
}
function initThemeSwitcher() {
  const saved = getStoredTheme();
  applyThemeToDOM(saved || 'system');
  $('themeSwitcher')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.theme-btn');
    if (btn) setTheme(btn.dataset.theme);
  });
  const mq = window.matchMedia('(prefers-color-scheme: light)');
  if (mq.addEventListener) {
    mq.addEventListener('change', () => {
      if (!getStoredTheme()) {
        applyThemeToDOM('system');
        window.dispatchEvent(new CustomEvent('themechange', { detail: { mode: getCurrentTheme() } }));
      }
    });
  }
  window.addEventListener('storage', (e) => {
    if (e.key === THEME_STORAGE_KEY) {
      applyThemeToDOM(e.newValue || 'system');
      window.dispatchEvent(new CustomEvent('themechange', { detail: { mode: getCurrentTheme() } }));
    }
  });
}

// ===== CORE MATH HELPERS =====
function calcSMA(data, p) {
  if (!data || data.length < p || p <= 0) return null;
  return avg(data.slice(data.length - p));
}

function calcRSI(data, p = 14) {
  if (!data || data.length < p + 1) return null;
  let g = 0;
  let l = 0;
  for (let i = 1; i <= p; i++) {
    const d = data[i] - data[i - 1];
    if (d >= 0) g += d;
    else l -= d;
  }
  let aG = g / p;
  let aL = l / p;
  for (let i = p + 1; i < data.length; i++) {
    const d = data[i] - data[i - 1];
    if (d >= 0) {
      aG = (aG * (p - 1) + d) / p;
      aL = (aL * (p - 1)) / p;
    } else {
      aG = (aG * (p - 1)) / p;
      aL = (aL * (p - 1) - d) / p;
    }
  }
  if (aL === 0) return 100;
  return 100 - 100 / (1 + aG / aL);
}

function getBlockReward(date) {
  let reward = 50;
  for (const h of HALVINGS) {
    if (date >= h.date) reward /= 2;
  }
  return reward;
}

// ===== CATEGORY A: ON-CHAIN INDICATORS (PROXY FALLBACKS + RISK CURVES) =====
function scoreMVRVZ(z) {
  return lerpScore(z, [[-0.5, 2], [0, 10], [1.0, 28], [2.5, 50], [4.5, 75], [6.5, 92], [8.0, 99]]);
}
function scoreNUPL(nuplRatio) {
  return lerpScore(nuplRatio, [[-0.25, 2], [0, 15], [0.25, 38], [0.50, 65], [0.65, 85], [0.75, 97]]);
}
function scorePuell(puell) {
  return lerpScore(puell, [[0.3, 4], [0.5, 15], [1.0, 38], [2.0, 62], [3.5, 84], [5.0, 97]]);
}
function scoreDeltaRatio(ratio) {
  return lerpScore(ratio, [[0.9, 4], [1.2, 14], [2.0, 35], [3.5, 65], [5.5, 88], [7.5, 97]]);
}

function calcNUPLProxy(dailyPrices, currentPrice) {
  if (!dailyPrices || dailyPrices.length < 365) return { hasData: false, risk: null };
  const maLen = dailyPrices.length >= 1460 ? 1460 : 365;
  const realizedPrice = calcSMA(dailyPrices, maLen);
  const price = currentPrice || dailyPrices[dailyPrices.length - 1];
  if (!realizedPrice || !price) return { hasData: false, risk: null };
  const ratio = (price - realizedPrice) / price;
  const label = ratio > 0.5 ? 'Euphoria' : ratio > 0.25 ? 'Belief' : ratio > 0 ? 'Hope' : 'Capitulation';
  const signal = ratio > 0.5 ? 'bearish' : ratio < 0 ? 'bullish' : 'neutral';
  return {
    hasData: true,
    ratio,
    valuePct: ratio * 100,
    realizedPrice,
    label,
    signal,
    risk: scoreNUPL(ratio),
    source: `${maLen}d MA proxy`,
  };
}

function calcMVRVZProxy(dailyPrices, currentPrice) {
  if (!dailyPrices || dailyPrices.length < 365) return { hasData: false, risk: null };
  const maLen = dailyPrices.length >= 1460 ? 1460 : 365;
  const rp = calcSMA(dailyPrices, maLen);
  const sd = stdDev(dailyPrices.slice(-maLen));
  const price = currentPrice || dailyPrices[dailyPrices.length - 1];
  if (!rp || !sd || !price) return { hasData: false, risk: null };
  const z = (price - rp) / sd;
  const mvrv = price / rp;
  const signal = z > 5.5 ? 'bearish' : z < 0.2 ? 'bullish' : 'neutral';
  return {
    hasData: true,
    value: z,
    mvrv,
    signal,
    risk: scoreMVRVZ(z),
    source: `${maLen}d MA proxy`,
  };
}

function calcPuellProxy(dailyCandles) {
  if (!dailyCandles || dailyCandles.length < 365) return { hasData: false, risk: null };
  const revenues = dailyCandles.map(c => getBlockReward(new Date(c.t)) * 144 * c.c);
  const todayIssuance = revenues[revenues.length - 1];
  const avgIssuance = avg(revenues.slice(-365));
  if (!avgIssuance) return { hasData: false, risk: null };
  const value = todayIssuance / avgIssuance;
  const signal = value > 3.5 ? 'bearish' : value < 0.5 ? 'bullish' : 'neutral';
  return {
    hasData: true,
    value,
    todayIssuance,
    avgIssuance,
    signal,
    risk: scorePuell(value),
    source: 'Issuance proxy',
  };
}

// ===== CATEGORY B: CYCLE PRICE MODELS =====
function calc200WMA(weeklyCandles, currentPrice) {
  if (!weeklyCandles || weeklyCandles.length < 50) return { hasData: false, risk: null };
  const closes = weeklyCandles.map(c => c.c);
  const len = Math.min(200, closes.length);
  const sma200w = calcSMA(closes, len);
  const price = currentPrice || closes[closes.length - 1];
  if (!sma200w || !price) return { hasData: false, risk: null };
  const multiple = price / sma200w;
  const risk = lerpScore(multiple, [[0.85, 2], [1.0, 10], [1.4, 28], [2.0, 50], [3.0, 75], [4.0, 94], [5.0, 99]]);
  return { hasData: true, sma200w, multiple, weeksUsed: len, risk };
}

function calcPiCycle(dailyPrices) {
  if (!dailyPrices || dailyPrices.length < 350) return { hasData: false, risk: null };
  const sma111 = calcSMA(dailyPrices, 111);
  const sma350 = calcSMA(dailyPrices, 350);
  if (!sma111 || !sma350) return { hasData: false, risk: null };
  const multiplierLine = sma350 * 2;
  const ratio = sma111 / multiplierLine;
  const distPct = ((sma111 - multiplierLine) / multiplierLine) * 100;
  const risk = lerpScore(ratio, [[0.35, 5], [0.50, 18], [0.70, 42], [0.85, 68], [0.95, 85], [1.00, 96], [1.05, 99]]);
  return {
    hasData: true,
    sma111,
    multiplierLine,
    ratio,
    distPct,
    above: sma111 >= multiplierLine,
    risk,
  };
}

function calc2YMultiplier(dailyPrices, currentPrice) {
  if (!dailyPrices || dailyPrices.length < 730) return { hasData: false, risk: null };
  const sma730 = calcSMA(dailyPrices, 730);
  const price = currentPrice || dailyPrices[dailyPrices.length - 1];
  if (!sma730 || !price) return { hasData: false, risk: null };
  const topLine = sma730 * 5;
  const pos = Math.log(price / sma730) / Math.log(5);
  const risk = lerpScore(pos, [[-0.25, 3], [0.0, 15], [0.35, 40], [0.65, 65], [0.85, 84], [1.0, 96]]);
  return { hasData: true, sma730, topLine, multiple: price / sma730, pos, risk };
}

function calcMayerMultiple(dailyPrices, currentPrice) {
  if (!dailyPrices || dailyPrices.length < 200) return { hasData: false, risk: null };
  const sma200d = calcSMA(dailyPrices, 200);
  const price = currentPrice || dailyPrices[dailyPrices.length - 1];
  if (!sma200d || !price) return { hasData: false, risk: null };
  const mayer = price / sma200d;
  const risk = lerpScore(mayer, [[0.6, 4], [0.8, 16], [1.0, 32], [1.4, 52], [2.0, 76], [2.4, 90], [3.0, 98]]);
  return { hasData: true, sma200d, mayer, risk };
}

function calcPowerLaw(currentPrice, nowMs = Date.now()) {
  if (!currentPrice || !isFinite(currentPrice)) return { hasData: false, risk: null };
  const genesisMs = Date.UTC(2009, 0, 3);
  const days = (nowMs - genesisMs) / 86400000;
  if (days <= 0) return { hasData: false, risk: null };
  const fairValue = Math.pow(10, -17.01593313) * Math.pow(days, 5.84509376);
  const support = fairValue * 0.42;
  const resistance = fairValue * 3.0;
  const ratio = currentPrice / fairValue;
  const risk = lerpScore(ratio, [[0.42, 4], [0.65, 18], [1.0, 45], [1.6, 68], [2.4, 86], [3.2, 97]]);
  return { hasData: true, fairValue, support, resistance, ratio, risk };
}

function calcATHDrawdown(weeklyCandles, currentPrice) {
  if (!weeklyCandles || !weeklyCandles.length || !currentPrice) return { hasData: false, risk: null };
  const ath = Math.max(...weeklyCandles.map(c => c.h), currentPrice);
  const drawdownPct = ((currentPrice - ath) / ath) * 100;
  const risk = lerpScore(drawdownPct, [[-80, 3], [-65, 14], [-45, 30], [-25, 50], [-10, 70], [0, 82]]);
  return { hasData: true, ath, drawdownPct, risk };
}

// ===== CATEGORY C: HALVING & MINING =====
function calcHalvingCycle(now = new Date()) {
  const last = HALVINGS[HALVINGS.length - 1];
  const rawDays = Math.max(0, Math.floor((now - last.date) / 86400000));
  const totalWeeks = HALVING_ZONES.CYCLE_TOTAL_WEEKS;
  const rawWeeks = Math.floor(rawDays / 7);
  const weeksSince = rawWeeks % totalWeeks;
  const daysSince = rawDays % (totalWeeks * 7);
  const w = weeksSince;

  let zone, zoneClass, risk, distanceLabel;
  if (w < HALVING_ZONES.PROFIT_START_WEEK) {
    zone = 'Early Cycle';
    zoneClass = 'zone-early';
    risk = lerpScore(w, [[0, 22], [45, 48]]);
    distanceLabel = `Profit in ${HALVING_ZONES.PROFIT_START_WEEK - w}wk`;
  } else if (w < HALVING_ZONES.PROFIT_END_WEEK) {
    zone = 'Profit Zone';
    zoneClass = 'zone-profit';
    risk = lerpScore(w, [[45, 50], [72, 85], [85, 92]]);
    distanceLabel = `Distribution in ${HALVING_ZONES.PROFIT_END_WEEK - w}wk`;
  } else if (w < HALVING_ZONES.DCA_START_WEEK) {
    zone = 'Bear / Distribution';
    zoneClass = 'zone-distribution';
    risk = lerpScore(w, [[85, 82], [115, 45], [140, 18]]);
    distanceLabel = `DCA in ${HALVING_ZONES.DCA_START_WEEK - w}wk`;
  } else {
    zone = 'DCA Accumulation';
    zoneClass = 'zone-dca';
    risk = lerpScore(w, [[140, 15], [175, 12], [208, 22]]);
    distanceLabel = `DCA zone · wk ${w}`;
  }

  return {
    daysSince,
    weeksSince,
    zone,
    zoneClass,
    risk,
    distanceLabel,
    positionPct: clamp((w / totalWeeks) * 100, 0, 100),
    lastHalvingDate: last.date,
    profitStartWeek: HALVING_ZONES.PROFIT_START_WEEK,
    profitEndWeek: HALVING_ZONES.PROFIT_END_WEEK,
    dcaStartWeek: HALVING_ZONES.DCA_START_WEEK,
    totalWeeks,
  };
}

function calcHashRibbons(hrData) {
  if (!hrData || hrData.length < 62) return { hasData: false, risk: null };
  const vals = hrData.map(h => h.v);
  const n = vals.length;
  const sma30 = calcSMA(vals, 30);
  const sma60 = calcSMA(vals, 60);
  if (!sma30 || !sma60) return { hasData: false, risk: null };

  const delta = sma30 - sma60;
  const deltaPct = (delta / sma60) * 100;
  const isCapitulating = sma30 < sma60;

  let recovering = false;
  if (isCapitulating && vals.length >= 33) {
    recovering = avg(vals.slice(-3)) > avg(vals.slice(-6, -3));
  }

  const prev30_10d = calcSMA(vals.slice(0, -10), 30) || sma30;
  const prev60_10d = calcSMA(vals.slice(0, -10), 60) || sma60;
  const justRecovered = !isCapitulating && prev30_10d < prev60_10d;

  const prev30_3d = calcSMA(vals.slice(0, -3), 30) || sma30;
  const prev60_3d = calcSMA(vals.slice(0, -3), 60) || sma60;
  const capitulationStarted = isCapitulating && prev30_3d > prev60_3d;

  let status, signal, icon, risk;
  if (justRecovered) {
    status = 'Recovered (BUY)'; signal = 'bullish'; icon = '🟢'; risk = 15;
  } else if (recovering) {
    status = 'Recovering'; signal = 'bullish'; icon = '🟡'; risk = 22;
  } else if (capitulationStarted || isCapitulating) {
    status = capitulationStarted ? 'Capitulation Start' : 'Capitulation';
    signal = 'bearish'; icon = '🔴'; risk = 30;
  } else {
    status = 'Healthy'; signal = 'bullish'; icon = '🟢'; risk = 50;
  }

  const capitulationZones = [];
  let inCap = false;
  let capStart = -1;
  const validSpan = Math.max(1, n - 60);
  for (let i = 60; i < n; i++) {
    const s30 = calcSMA(vals.slice(0, i + 1), 30);
    const s60 = calcSMA(vals.slice(0, i + 1), 60);
    if (!s30 || !s60) continue;
    if (s30 < s60 && !inCap) { inCap = true; capStart = i; }
    else if (s30 >= s60 && inCap) {
      inCap = false;
      capitulationZones.push({
        pctStart: ((capStart - 60) / validSpan) * 100,
        pctEnd: ((i - 60) / validSpan) * 100,
      });
    }
  }
  if (inCap) capitulationZones.push({ pctStart: ((capStart - 60) / validSpan) * 100, pctEnd: 100 });

  return {
    hasData: true,
    sma30,
    sma60,
    deltaPct,
    isCapitulating,
    recovering,
    justRecovered,
    capitulationStarted,
    status,
    signal,
    icon,
    risk,
    capitulationZones,
  };
}

function calcDifficultyFromSeries(diffArr) {
  if (!diffArr || !diffArr.length) return { hasData: false, risk: null };
  const latest = diffArr[diffArr.length - 1];
  const adj = Number(latest.adjustment || 0);
  const risk = lerpScore(adj, [[-10, 25], [-3, 35], [0, 50], [5, 55], [12, 65]]);
  const signal = adj > 1 ? 'bullish' : adj < -1 ? 'bearish' : 'neutral';
  return { hasData: true, adjustment: adj, signal, risk };
}

// ===== CATEGORY D: MACRO LIQUIDITY =====
function computeDXYFromRates(rates) {
  if (!rates) return null;
  const w = { EUR: 0.576, JPY: 0.136, GBP: 0.119, CAD: 0.091, SEK: 0.042, CHF: 0.036 };
  let dxy = 50.14348112;
  for (const [ccy, weight] of Object.entries(w)) {
    const rate = rates[ccy];
    if (!rate || rate <= 0) return null;
    dxy *= Math.pow(rate, weight);
  }
  return dxy;
}

function calcDXYSignal(dxy) {
  if (dxy == null || !isFinite(dxy)) return null;
  const signal = dxy > 105 ? 'bearish' : dxy < 98 ? 'bullish' : 'neutral';
  const risk = lerpScore(dxy, [[92, 20], [98, 35], [102, 50], [106, 70], [112, 88]]);
  return { value: dxy, signal, risk };
}

function findValueDaysAgo(series, targetDays) {
  if (!series || !series.length) return null;
  const latestTs = Date.parse(series[0].date);
  if (!isFinite(latestTs)) {
    return series[series.length - 1].value;
  }
  const targetTs = latestTs - targetDays * 86400000;
  for (let i = 1; i < series.length; i++) {
    const ts = Date.parse(series[i].date);
    if (isFinite(ts) && ts <= targetTs) {
      return series[i].value;
    }
  }
  return series[series.length - 1].value;
}

function calcRealYieldSignal(ryData) {
  if (!ryData || ryData.length < 15) return null;
  const latest = ryData[0].value;
  const thirtyAgo = findValueDaysAgo(ryData, 30);
  const ninetyAgo = findValueDaysAgo(ryData, 90);
  if (thirtyAgo == null || ninetyAgo == null) return null;
  const change30d = latest - thirtyAgo;
  const change90d = latest - ninetyAgo;

  let signal = 'neutral';
  if (change30d > 0.3 || change90d > 0.6) signal = 'bearish';
  else if (change30d < -0.3 || change90d < -0.6) signal = 'bullish';

  const risk = lerpScore(change30d, [[-0.8, 18], [-0.3, 32], [0, 50], [0.3, 68], [0.8, 85]]);
  return { value: latest, change30d, change90d, signal, risk };
}

function calcM2Signal(m2Data) {
  if (!m2Data || m2Data.length < 13) return null;
  const latest = m2Data[0].value;
  const oneYearAgo = findValueDaysAgo(m2Data, 365);
  if (!oneYearAgo) return null;
  const yoyChange = ((latest - oneYearAgo) / oneYearAgo) * 100;
  const signal = yoyChange > 5 ? 'bullish' : yoyChange < 0 ? 'bearish' : 'neutral';
  const risk = lerpScore(yoyChange, [[-4, 82], [0, 65], [5, 45], [10, 28], [18, 15]]);
  return { value: latest, yoyChange, signal, risk };
}

function calcFedBalanceSignal(fedData) {
  if (!fedData || fedData.length < 5) return null;
  const latest = fedData[0].value;
  const fourWeeksAgo = findValueDaysAgo(fedData, 28);
  if (!fourWeeksAgo) return null;
  const monthlyChange = ((latest - fourWeeksAgo) / fourWeeksAgo) * 100;
  const signal = monthlyChange > 0.5 ? 'bullish' : monthlyChange < -0.3 ? 'bearish' : 'neutral';
  const risk = lerpScore(monthlyChange, [[-2.0, 78], [-0.5, 62], [0, 50], [0.5, 36], [2.0, 20]]);
  return { value: latest, monthlyChange, signal, risk };
}

// ===== UNIFIED 4-YEAR CYCLE RISK ENGINE =====
function getWeights() {
  try {
    const parsed = JSON.parse(localStorage.getItem(WEIGHT_STORAGE_KEY));
    if (parsed && typeof parsed === 'object') return { ...DEFAULT_WEIGHTS, ...parsed };
  } catch { /* ignore */ }
  return { ...DEFAULT_WEIGHTS };
}
function saveWeights(w) {
  try { localStorage.setItem(WEIGHT_STORAGE_KEY, JSON.stringify(w)); } catch { /* ignore */ }
}
function resetWeights() {
  try { localStorage.removeItem(WEIGHT_STORAGE_KEY); } catch { /* ignore */ }
  return { ...DEFAULT_WEIGHTS };
}

function getCycleVerdictMeta(cycleRisk) {
  if (cycleRisk <= 20) return { action: 'STRONG BUY', zoneClass: 'strong-buy', subtitle: 'Generational Accumulation Zone' };
  if (cycleRisk <= 40) return { action: 'ACCUMULATE', zoneClass: 'accumulate', subtitle: 'DCA Value Zone' };
  if (cycleRisk < 65) return { action: 'HOLD', zoneClass: 'hold', subtitle: 'Mid-Cycle · Stay Positioned' };
  if (cycleRisk < 80) return { action: 'SCALE OUT', zoneClass: 'scale-out', subtitle: 'Take Profit Gradually' };
  return { action: 'STRONG SELL', zoneClass: 'strong-sell', subtitle: 'Cycle Top Danger Zone' };
}

function calcCycleRisk(state, weights) {
  const w = weights || getWeights();

  const avgValid = (items) => {
    const valid = items.filter(x => x.risk != null && isFinite(x.risk));
    if (!valid.length) return { score: null, items };
    return { score: avg(valid.map(x => x.risk)), items };
  };

  const onchainCat = avgValid([
    { name: 'MVRV Z-Score', risk: state.mvrv?.hasData ? state.mvrv.risk : null },
    { name: 'NUPL', risk: state.nupl?.hasData ? state.nupl.risk : null },
    { name: 'Puell Multiple', risk: state.puellMultiple?.hasData ? state.puellMultiple.risk : null },
    { name: 'Delta Cap', risk: state.deltaCap?.hasData ? state.deltaCap.risk : null },
  ]);

  const modelsCat = avgValid([
    { name: '200W MA', risk: state.wma200?.hasData ? state.wma200.risk : null },
    { name: 'Pi Cycle', risk: state.piCycle?.hasData ? state.piCycle.risk : null },
    { name: '2Y MA Mult', risk: state.ma2y?.hasData ? state.ma2y.risk : null },
    { name: 'Mayer Mult', risk: state.mayer?.hasData ? state.mayer.risk : null },
    { name: 'Power Law', risk: state.powerLaw?.hasData ? state.powerLaw.risk : null },
    { name: 'ATH Drawdown', risk: state.athDrawdown?.hasData ? state.athDrawdown.risk : null },
  ]);

  const halvingCat = avgValid([
    { name: 'Halving Cycle', risk: state.halving?.risk ?? null },
    { name: 'Hash Ribbons', risk: state.hashRibbons?.hasData ? state.hashRibbons.risk : null },
    { name: 'Difficulty Adj', risk: state.difficultyData?.hasData ? state.difficultyData.risk : null },
  ]);

  const macroCat = avgValid([
    { name: '10Y Real Yield', risk: state.realYieldSignal?.risk ?? null },
    { name: 'M2 YoY', risk: state.m2Signal?.risk ?? null },
    { name: 'Fed Balance', risk: state.fedSignal?.risk ?? null },
    { name: 'DXY', risk: state.dxySignal?.risk ?? null },
  ]);

  const categories = [
    { key: 'onchain', label: 'On-Chain Valuation', short: 'On-Chain', cat: onchainCat },
    { key: 'cycleModels', label: 'Cycle Price Models', short: 'Cycle Models', cat: modelsCat },
    { key: 'halvingMining', label: 'Halving & Mining', short: 'Halving & Mining', cat: halvingCat },
    { key: 'macro', label: 'Macro Liquidity', short: 'Macro', cat: macroCat },
  ].map(c => {
    const wt = w[c.key] ?? DEFAULT_WEIGHTS[c.key];
    return {
      key: c.key,
      label: c.label,
      short: c.short,
      weight: wt,
      score: c.cat.score,
      items: c.cat.items,
      activeCount: c.cat.items.filter(i => i.risk != null).length,
    };
  });

  let weightedSum = 0;
  let activeWeightSum = 0;
  for (const c of categories) {
    if (c.weight > 0 && c.score != null) {
      weightedSum += c.score * c.weight;
      activeWeightSum += c.weight;
    }
  }

  const cycleRisk = activeWeightSum > 0 ? round(weightedSum / activeWeightSum) : 50;
  const meta = getCycleVerdictMeta(cycleRisk);

  return {
    cycleRisk,
    action: meta.action,
    zoneClass: meta.zoneClass,
    subtitle: meta.subtitle,
    categories: categories.map(c => ({
      ...c,
      sharePct: activeWeightSum > 0 && c.weight > 0 && c.score != null ? (c.weight / activeWeightSum) * 100 : 0,
    })),
  };
}

// ===== SEPARATE TACTICAL TIMING =====
function calcFearGreed(fngData) {
  if (!fngData || !fngData.data || !fngData.data.length) return null;
  const latest = parseInt(fngData.data[0].value, 10);
  const vals = fngData.data.map(d => parseInt(d.value, 10));
  const trend = vals.length > 1 ? vals[0] - vals[vals.length - 1] : 0;
  const classification = fngData.data[0].value_classification;
  const signal = latest < 30 ? 'bullish' : latest > 70 ? 'bearish' : 'neutral';
  return { value: latest, signal, classification, trend };
}

function calcDivergence(dailyPrices) {
  if (!dailyPrices || dailyPrices.length < 40) return { bullish: false, bearish: false };
  const rsi = [];
  for (let i = 14; i < dailyPrices.length; i++) {
    const r = calcRSI(dailyPrices.slice(0, i + 1), 14);
    rsi.push(r != null ? r : 50);
  }
  const lookback = 25;
  const lastN = dailyPrices.slice(-lookback);
  const lastRsi = rsi.slice(-lookback);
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
  const bullish = priceLow1 > 0 && priceLow2 > 0 && priceLow1 < priceLow2 && rsiLow1 > rsiLow2;
  const bearish = priceHigh1 > 0 && priceHigh2 > 0 && priceHigh1 > priceHigh2 && rsiHigh1 < rsiHigh2;
  return { bullish, bearish };
}

function calcUSDTDominance(usdtData, globalData) {
  if (!usdtData || !globalData?.data?.total_market_cap?.usd) return null;
  const totalMC = globalData.data.total_market_cap.usd;
  const usdtMC = usdtData.marketCap;
  if (!totalMC || !usdtMC) return null;
  const dominance = (usdtMC / totalMC) * 100;
  const signal = dominance > 7.5 ? 'bullish' : dominance < 4 ? 'bearish' : 'neutral';
  return { dominance, usdtMC, totalMC, signal };
}

function calcTacticalTiming({ fearGreed, rsiDaily, rsiWeekly, divergence, futuresData, usdtDominance }) {
  // Higher score = more bullish short-term tactical entry
  const scores = [];

  if (fearGreed) {
    scores.push(lerpScore(fearGreed.value, [[10, 92], [25, 78], [50, 50], [75, 22], [90, 8]]));
  }
  if (rsiDaily != null) {
    scores.push(lerpScore(rsiDaily, [[20, 90], [30, 75], [50, 50], [70, 25], [85, 10]]));
  }
  if (rsiWeekly != null) {
    scores.push(lerpScore(rsiWeekly, [[25, 88], [35, 72], [55, 50], [75, 24], [88, 10]]));
  }
  if (divergence) {
    if (divergence.bullish) scores.push(80);
    else if (divergence.bearish) scores.push(20);
  }
  if (futuresData) {
    scores.push(lerpScore(futuresData.fundingRate * 100, [[-0.03, 85], [-0.01, 68], [0.01, 50], [0.03, 30], [0.08, 12]]));
    scores.push(lerpScore(futuresData.lsRatio, [[0.6, 82], [0.8, 68], [1.2, 50], [1.8, 30], [2.5, 15]]));
    scores.push(lerpScore(futuresData.takerRatio, [[0.7, 18], [0.9, 34], [1.0, 50], [1.1, 66], [1.4, 84]]));
  }
  if (usdtDominance) {
    scores.push(lerpScore(usdtDominance.dominance, [[3.5, 25], [4.5, 40], [6.0, 50], [7.5, 68], [9.5, 82]]));
  }

  const score = scores.length ? round(avg(scores)) : 50;
  const label = score >= 60 ? 'BULLISH' : score <= 40 ? 'BEARISH' : 'NEUTRAL';
  const cls = label.toLowerCase();
  return { score, label, cls };
}

// ===== DATA FETCHERS & CACHING =====
async function cachedSlowFetch(key, fetcher, forceSlow = false) {
  const entry = slowCache[key];
  if (!forceSlow && entry.data !== null && (Date.now() - entry.ts) < SLOW_TTL_MS) {
    return entry.data;
  }
  const data = await fetcher();
  if (data !== null) {
    entry.data = data;
    entry.ts = Date.now();
  }
  return data;
}

async function fetchBTCPrice() {
  try {
    const r = await fetchWithTimeout(API.PRICE);
    if (r.ok) {
      const d = await r.json();
      const price = d?.quotes?.USD?.price;
      if (price && isFinite(price)) {
        return { price, change24h: d.quotes.USD.percent_change_24h || 0, source: 'CoinPaprika' };
      }
    }
  } catch { /* fall through to Binance ticker failover */ }

  const r2 = await fetchWithTimeout(API.BINANCE_TICKER);
  if (!r2.ok) throw new Error('Price APIs failed');
  const d2 = await r2.json();
  const price = parseFloat(d2.lastPrice);
  const change24h = parseFloat(d2.priceChangePercent) || 0;
  if (!isFinite(price) || price <= 0) throw new Error('Invalid Binance price');
  return { price, change24h, source: 'Binance fallback' };
}

async function fetchGlobal() {
  try {
    const r = await fetchWithTimeout(API.GLOBAL);
    if (!r.ok) return null;
    const d = await r.json();
    return {
      data: {
        total_market_cap: { usd: d.market_cap_usd || 0 },
        market_cap_percentage: { btc: d.bitcoin_dominance_percentage || 0 },
        total_volume: { usd: d.volume_24h_usd || 0 },
      },
    };
  } catch { return null; }
}

async function fetchUSDTData() {
  try {
    const r = await fetchWithTimeout(API.USDT);
    if (!r.ok) return null;
    const d = await r.json();
    return { marketCap: d.quotes?.USD?.market_cap || 0, price: d.quotes?.USD?.price || 0 };
  } catch { return null; }
}

async function fetchFearGreed() {
  try { const r = await fetchWithTimeout(API.FEAR_GREED); return r.ok ? await r.json() : null; }
  catch { return null; }
}

async function fetchHashRate3D() {
  try {
    const r = await fetchWithTimeout(API.HASH_RATE_3D);
    if (!r.ok) return 0;
    const d = await r.json();
    return d.currentHashrate ? Math.round(d.currentHashrate / 1e9) : 0;
  } catch { return 0; }
}

async function fetchMempoolSafe() {
  try { const r = await fetchWithTimeout(API.MEMPOOL); return r.ok ? await r.json() : null; }
  catch { return null; }
}

async function fetchFuturesData() {
  try {
    const [fundRes, oiRes, lsRes, takerRes] = await Promise.all([
      fetchWithTimeout(API.FUNDING_RATE), fetchWithTimeout(API.OPEN_INTEREST),
      fetchWithTimeout(API.LS_RATIO), fetchWithTimeout(API.TAKER_BS),
    ]);
    const funding = fundRes.ok ? await fundRes.json() : null;
    const oi = oiRes.ok ? await oiRes.json() : null;
    const ls = lsRes.ok ? await lsRes.json() : null;
    const taker = takerRes.ok ? await takerRes.json() : null;
    if (!funding) return null;

    const fr = parseFloat(funding.lastFundingRate) || 0;
    const frSignal = fr > 0.0003 ? 'bearish' : fr < -0.0001 ? 'bullish' : 'neutral';

    const lsRatio = ls?.[0] ? parseFloat(ls[0].longShortRatio) || 1 : 1;
    const lsSignal = lsRatio > 1.8 ? 'bearish' : lsRatio < 0.8 ? 'bullish' : 'neutral';

    const takerRatio = taker?.[0] ? parseFloat(taker[0].buySellRatio) || 1 : 1;
    const takerSignal = takerRatio > 1.1 ? 'bullish' : takerRatio < 0.9 ? 'bearish' : 'neutral';

    const openInterest = oi ? parseFloat(oi.openInterest) || 0 : 0;
    return { fundingRate: fr, frSignal, lsRatio, lsSignal, takerRatio, takerSignal, openInterest };
  } catch { return null; }
}

async function fetchDailyCandles(minDays = 1500) {
  const limit = Math.min(minDays, 1000);
  const r = await fetchWithTimeout(`${API.BINANCE_KLINES}?symbol=BTCUSDT&interval=1d&limit=${limit}`);
  if (!r.ok) return [];
  const d = await r.json();
  let candles = d.map(k => ({ t: k[0], h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]), v: parseFloat(k[5]) }));
  if (minDays > 1000 && candles.length === 1000) {
    const endTime = candles[0].t - 1;
    const remaining = Math.min(minDays - 1000, 1000);
    const r2 = await fetchWithTimeout(`${API.BINANCE_KLINES}?symbol=BTCUSDT&interval=1d&endTime=${endTime}&limit=${remaining}`);
    if (r2.ok) {
      const d2 = await r2.json();
      const older = d2.map(k => ({ t: k[0], h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]), v: parseFloat(k[5]) }));
      candles = [...older, ...candles];
    }
  }
  return candles;
}

async function fetchWeeklyCandles(limit = 500) {
  try {
    const r = await fetchWithTimeout(`${API.BINANCE_KLINES}?symbol=BTCUSDT&interval=1w&limit=${limit}`);
    if (!r.ok) return [];
    const d = await r.json();
    return d.map(k => ({ t: k[0], h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]), v: parseFloat(k[5]) }));
  } catch { return []; }
}

async function fetchOnChain() {
  try {
    const r = await fetchWithTimeout(API.ONCHAIN, {}, 12000);
    if (!r.ok) return null;
    const d = await r.json();
    return d.success ? d : null;
  } catch { return null; }
}

async function fetchHashRate3MFull() {
  try {
    const r = await fetchWithTimeout(API.HASH_RATE_3M);
    if (!r.ok) return null;
    const d = await r.json();
    return {
      hashrates: (d.hashrates || []).map(h => ({ ts: h.timestamp * 1000, v: h.avgHashrate })),
      difficulty: d.difficulty || [],
    };
  } catch { return null; }
}

async function fetchChainStats() {
  try {
    const r = await fetchWithTimeout(API.CHAIN_STATS);
    if (!r.ok) return null;
    const d = await r.json();
    return {
      totalFeesBtc: Math.abs((d.total_fees_btc || 0) / 1e8),
      nTx: d.n_tx || 0,
    };
  } catch { return null; }
}

async function fetchDXY() {
  try {
    const r = await fetchWithTimeout(API.FOREX);
    if (!r.ok) return null;
    const d = await r.json();
    return computeDXYFromRates(d.rates);
  } catch { return null; }
}

async function fetchFredSeries(series) {
  try {
    const r = await fetchWithTimeout(API.FRED(series));
    if (!r.ok) return null;
    const d = await r.json();
    return (d.observations || [])
      .filter(o => o.value !== '.' && !isNaN(parseFloat(o.value)))
      .map(o => ({ date: o.date, value: parseFloat(o.value) }));
  } catch { return null; }
}

// ===== HISTORY =====
function getHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_STORAGE_KEY) || '[]'); }
  catch { return []; }
}
function shouldSaveHistory(prevEntry, nextEntry, forceSlow = false) {
  if (!prevEntry) return true;
  if (forceSlow) return true;
  if (prevEntry.action !== nextEntry.action) return true;
  if (Math.abs((nextEntry.risk ?? 0) - (prevEntry.risk ?? 0)) >= 2) return true;
  if ((nextEntry.time - prevEntry.time) >= HISTORY_MIN_INTERVAL_MS) return true;
  return false;
}
function saveHistory(entry, forceSlow = false) {
  try {
    const h = getHistory();
    if (!shouldSaveHistory(h[0], entry, forceSlow)) return false;
    h.unshift(entry);
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(h.slice(0, 30)));
    return true;
  } catch { return false; }
}
function clearHistory() {
  try { localStorage.removeItem(HISTORY_STORAGE_KEY); } catch { /* ignore */ }
  renderHistory();
}
function exportHistoryCSV() {
  const h = getHistory();
  if (!h.length) {
    showToast('neutral', 'No History', 'Wait for at least one snapshot before exporting');
    return;
  }
  const headers = ['Timestamp', 'Price_USD', 'Cycle_Risk', 'Verdict', 'MVRV_Z', 'NUPL_Pct', '200W_Multiple', 'Tactical'];
  const rows = h.map(e => [
    new Date(e.time).toISOString(),
    e.price != null ? Number(e.price).toFixed(2) : '',
    e.risk ?? '',
    e.action ?? '',
    e.mvrvZ != null ? e.mvrvZ.toFixed(2) : '',
    e.nuplPct != null ? e.nuplPct.toFixed(1) : '',
    e.wma200Mult != null ? e.wma200Mult.toFixed(2) : '',
    e.tactical ?? '',
  ]);
  const csv = [headers, ...rows].map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `btc-cycle-history-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function renderHistory() {
  const tb = $('historyBody');
  if (!tb) return;
  const h = getHistory();
  if (!h.length) {
    tb.innerHTML = '<tr><td colspan="8" class="empty-state">No snapshots yet — awaiting data</td></tr>';
    return;
  }
  tb.innerHTML = h.map(e => {
    const zoneClass = escapeHtml(e.zoneClass || 'hold');
    const action = escapeHtml(e.action || 'HOLD');
    const tactical = escapeHtml(e.tactical || 'NEUTRAL');
    const tacticalCls = escapeHtml((e.tactical || 'neutral').toLowerCase());
    return `
    <tr>
      <td>${escapeHtml(fmtTime(e.time))}</td>
      <td>${escapeHtml(fmtPrice(e.price))}</td>
      <td>${escapeHtml(e.risk)}%</td>
      <td><span class="signal-badge ${zoneClass}">${action}</span></td>
      <td>${e.mvrvZ != null ? e.mvrvZ.toFixed(2) : '—'}</td>
      <td>${e.nuplPct != null ? e.nuplPct.toFixed(1) + '%' : '—'}</td>
      <td>${e.wma200Mult != null ? e.wma200Mult.toFixed(2) + '×' : '—'}</td>
      <td><span class="tactical-pill ${tacticalCls}">${tactical}</span></td>
    </tr>
  `;
  }).join('');
}

// ===== TOASTS & NOTIFICATIONS =====
function showToast(type, title, msg) {
  const c = $('toastContainer');
  if (!c) return;
  const safeType = ['bullish', 'bearish', 'neutral'].includes(type) ? type : 'neutral';
  const t = document.createElement('div');
  t.className = 'toast ' + safeType;
  const icon = safeType === 'bullish' ? '🟢' : safeType === 'bearish' ? '🔴' : '⚪';
  t.innerHTML = `<div>${icon}</div><div><div class="toast-title">${escapeHtml(title)}</div><div class="toast-msg">${escapeHtml(msg)}</div></div>`;
  c.appendChild(t);
  setTimeout(() => t.remove(), 4500);
}

function getAlertsEnabled() {
  try { return localStorage.getItem(ALERTS_STORAGE_KEY) === '1'; } catch { return false; }
}
function updateAlertsButtonUI() {
  const btn = $('alertsBtn');
  if (!btn) return;
  const enabled = getAlertsEnabled() && (typeof Notification === 'undefined' || Notification.permission === 'granted');
  btn.classList.toggle('active', enabled);
  btn.setAttribute('aria-pressed', String(enabled));
  btn.title = enabled ? 'Verdict alerts enabled (click to disable)' : 'Enable verdict change browser alerts';
}
async function toggleAlerts() {
  if (getAlertsEnabled()) {
    try { localStorage.removeItem(ALERTS_STORAGE_KEY); } catch { /* ignore */ }
    updateAlertsButtonUI();
    showToast('neutral', 'Alerts Disabled', 'Browser verdict change alerts turned off');
    return;
  }
  if (typeof Notification === 'undefined') {
    showToast('neutral', 'Unsupported', 'Browser notifications are not supported here');
    return;
  }
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (perm === 'granted') {
    try { localStorage.setItem(ALERTS_STORAGE_KEY, '1'); } catch { /* ignore */ }
    updateAlertsButtonUI();
    showToast('bullish', 'Alerts Enabled', 'You will be notified when 4-Year Cycle Verdict changes');
  } else {
    showToast('bearish', 'Permission Denied', 'Allow notifications in browser settings to enable alerts');
  }
}

function notifyVerdictChange(action, risk) {
  if (lastVerdictAction === null) { lastVerdictAction = action; return; }
  if (action !== lastVerdictAction && getAlertsEnabled() && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    new Notification(`BTC Cycle Verdict: ${action}`, {
      body: `Cycle Risk is now ${risk}/100 (${action})`,
    });
  }
  lastVerdictAction = action;
}

// ===== FEED HEALTH =====
function computeFeedHealth(checks) {
  const total = checks.length;
  const live = checks.filter(c => c.ok && !c.fallback).length;
  const fallbacks = checks.filter(c => c.ok && c.fallback).map(c => c.name);
  const failed = checks.filter(c => !c.ok).map(c => c.name);
  return { total, live, fallbacks, failed, allHealthy: failed.length === 0 && fallbacks.length === 0 };
}

function renderFeedHealth(health) {
  const el = $('feedHealthBadge');
  if (!el || !health) return;
  if (health.allHealthy) {
    el.textContent = `Feeds: ${health.live}/${health.total} live`;
    el.className = 'feed-health-badge ok';
    el.title = `All ${health.total} live & macro data feeds operational`;
  } else {
    const issues = [
      ...health.fallbacks.map(n => `${n} (proxy/fallback)`),
      ...health.failed.map(n => `${n} (unavailable)`),
    ];
    el.textContent = `Feeds: ${health.live}/${health.total} live`;
    el.className = 'feed-health-badge degraded';
    el.title = `Degraded feeds: ${issues.join(', ')}`;
  }
}

// ===== RENDER HELPERS =====
function setHeatFill(elId, risk) {
  const el = $(elId);
  if (!el) return;
  if (risk == null || !isFinite(risk)) {
    el.style.width = '0%';
    return;
  }
  el.style.width = clamp(risk, 0, 100) + '%';
  el.style.background = riskColorVar(risk);
}

function renderCycleVerdictUI(verdict) {
  const actionEl = $('cycleActionValue');
  if (actionEl) {
    actionEl.textContent = verdict.action;
    actionEl.className = 'metric-signal ' + verdict.zoneClass;
  }
  const scoreEl = $('cycleRiskScore');
  if (scoreEl) scoreEl.textContent = `Cycle Risk: ${verdict.cycleRisk} / 100`;

  const gaugeMarker = $('cycleGaugeMarker');
  if (gaugeMarker) gaugeMarker.style.left = verdict.cycleRisk + '%';

  const gaugeBubble = $('cycleGaugeBubble');
  if (gaugeBubble) {
    gaugeBubble.textContent = `${verdict.cycleRisk} · ${verdict.action}`;
    gaugeBubble.style.background = riskColorVar(verdict.cycleRisk);
  }

  const labelEl = $('cyclePositionLabel');
  if (labelEl) {
    labelEl.textContent = `${verdict.subtitle} (${verdict.cycleRisk}/100)`;
    labelEl.style.color = riskColorVar(verdict.cycleRisk);
  }

  const catsEl = $('cycleGaugeCategories');
  if (catsEl) {
    catsEl.innerHTML = verdict.categories.map(c => {
      const valStr = c.score != null ? Math.round(c.score) : '—';
      const cls = c.score == null ? 'neutral' : riskClass(c.score);
      const disabledNote = c.weight === 0 ? ' (off)' : '';
      return `<span class="cycle-ind ${escapeHtml(cls)}">${escapeHtml(c.short)}: ${escapeHtml(valStr)}${escapeHtml(disabledNote)}</span>`;
    }).join('');
  }

  const bd = $('signalBreakdown');
  if (bd) {
    bd.innerHTML = verdict.categories.map(c => {
      const catScoreStr = c.score != null ? c.score.toFixed(1) + '/100' : 'N/A';
      const contribPts = c.score != null ? ((c.score * c.sharePct) / 100).toFixed(1) : '0.0';
      const cls = c.score == null ? 'neutral' : riskClass(c.score);
      const subNames = c.items.filter(i => i.risk != null).map(i => `${i.name} (${Math.round(i.risk)})`).join(' · ');
      return `<div class="signal-factor">
        <div>
          <div class="factor-name">${escapeHtml(c.label)} · ${c.sharePct.toFixed(0)}% weight</div>
          <div class="factor-meta">${escapeHtml(subNames || 'No data')}</div>
        </div>
        <span class="factor-score ${escapeHtml(cls)}">${escapeHtml(catScoreStr)} (+${escapeHtml(contribPts)})</span>
      </div>`;
    }).join('');
  }
}

function recomputeAndRenderCycleVerdict() {
  if (!lastDashboardState) return;
  const verdict = calcCycleRisk(lastDashboardState, getWeights());
  lastDashboardState.verdict = verdict;
  renderCycleVerdictUI(verdict);
}

function renderUI(state) {
  const {
    price, change24h, lastUpdated, verdict, tactical,
    wma200, piCycle, ma2y, mayer, powerLaw, athDrawdown,
    mvrv, nupl, puellMultiple, deltaCap, txCount, chainStats,
    halving, hashRibbons, difficultyData, hashNum,
    realYieldSignal, m2Signal, fedSignal, dxySignal,
    fearGreed, futuresData, rsiDaily, rsiWeekly, divergence,
    globalData, usdtDominance, mempoolCount,
  } = state;

  $('lastUpdated').textContent = 'Updated: ' + lastUpdated;
  $('priceValue').textContent = fmtPrice(price, 2);
  const ce = $('priceChange');
  ce.textContent = (change24h >= 0 ? '+' : '') + change24h.toFixed(2) + '% (24h)';
  ce.className = 'metric-change ' + (change24h >= 0 ? 'positive' : 'negative');

  if (athDrawdown?.hasData) {
    $('athDrawdownMini').textContent = `${athDrawdown.drawdownPct.toFixed(1)}% from ATH (${fmtPrice(athDrawdown.ath)})`;
  }

  renderCycleVerdictUI(verdict);

  // Tactical badge (top + section)
  for (const id of ['tacticalBadge', 'tacticalSectionBadge']) {
    const el = $(id);
    if (el) {
      el.textContent = `${tactical.label} (${tactical.score})`;
      el.className = 'tactical-pill ' + tactical.cls;
    }
  }
  $('tacticalSub').textContent = `Short-term score ${tactical.score}/100 (separate)`;

  // Top snapshot pills
  $('snap200w').textContent = wma200?.hasData ? `${wma200.multiple.toFixed(2)}×` : '—';
  $('snapMvrv').textContent = mvrv?.hasData ? `Z ${mvrv.value.toFixed(2)}` : '—';
  $('snapNupl').textContent = nupl?.hasData ? `${nupl.valuePct.toFixed(1)}%` : '—';
  $('snapHalving').textContent = `W${halving.weeksSince} · ${halving.zone}`;
  $('snapFng').textContent = fearGreed ? `${fearGreed.value} (${fearGreed.classification})` : '—';

  // Section 1: Cycle Price Models
  if (wma200?.hasData) {
    $('wma200Value').textContent = `${wma200.multiple.toFixed(2)}×`;
    $('wma200Sub').textContent = `200W MA: ${fmtPrice(wma200.sma200w)} (${wma200.weeksUsed}w)`;
    setHeatFill('wma200Fill', wma200.risk);
  }
  if (piCycle?.hasData) {
    $('piCycleRatio').textContent = piCycle.ratio.toFixed(3);
    $('piCycleSub').textContent = piCycle.above
      ? `TOP CROSSOVER (+${piCycle.distPct.toFixed(1)}%)`
      : `Dist to cross: ${piCycle.distPct.toFixed(1)}% (top line ${fmtPrice(piCycle.multiplierLine)})`;
    setHeatFill('piCycleFill', piCycle.risk);
  }
  if (ma2y?.hasData) {
    $('ma2yValue').textContent = `${ma2y.multiple.toFixed(2)}×`;
    $('ma2ySub').textContent = `Buy: ${fmtPrice(ma2y.sma730)} · Sell(5×): ${fmtPrice(ma2y.topLine)}`;
    setHeatFill('ma2yFill', ma2y.risk);
  }
  if (mayer?.hasData) {
    $('mayerValue').textContent = `${mayer.mayer.toFixed(2)}×`;
    $('mayerSub').textContent = `200D SMA: ${fmtPrice(mayer.sma200d)}`;
    setHeatFill('mayerFill', mayer.risk);
  }
  if (powerLaw?.hasData) {
    $('powerLawValue').textContent = `${powerLaw.ratio.toFixed(2)}× Fair`;
    $('powerLawSub').textContent = `Fair: ${fmtPrice(powerLaw.fairValue)} · Floor: ${fmtPrice(powerLaw.support)}`;
    setHeatFill('powerLawFill', powerLaw.risk);
  }
  if (athDrawdown?.hasData) {
    $('athValue').textContent = `${athDrawdown.drawdownPct.toFixed(1)}%`;
    $('athSub').textContent = `ATH: ${fmtPrice(athDrawdown.ath)}`;
    setHeatFill('athFill', athDrawdown.risk);
  }

  // Section 2: On-Chain Valuation
  if (mvrv?.hasData) {
    $('mvrvBadge').textContent = `(${mvrv.source})`;
    $('mvrvValue').textContent = `Z: ${mvrv.value >= 0 ? '+' : ''}${mvrv.value.toFixed(2)}`;
    $('mvrvValue').className = 'onchain-value ' + mvrv.signal;
    $('mvrvSub').textContent = `MVRV Ratio: ${mvrv.mvrv ? mvrv.mvrv.toFixed(2) + '×' : '—'}`;
    setHeatFill('mvrvFill', mvrv.risk);
  }
  if (nupl?.hasData) {
    $('nuplBadge').textContent = `(${nupl.source})`;
    $('nuplValue').textContent = `${nupl.valuePct >= 0 ? '+' : ''}${nupl.valuePct.toFixed(1)}%`;
    $('nuplValue').className = 'onchain-value ' + nupl.signal;
    $('nuplSub').textContent = `Phase: ${nupl.label}`;
    setHeatFill('nuplFill', nupl.risk);
  }
  if (puellMultiple?.hasData) {
    $('puellBadge').textContent = `(${puellMultiple.source})`;
    $('puellValue').textContent = puellMultiple.value.toFixed(2);
    $('puellValue').className = 'onchain-value ' + puellMultiple.signal;
    $('puellSub').textContent = `Rev: $${(puellMultiple.todayIssuance / 1e6).toFixed(1)}M vs avg $${(puellMultiple.avgIssuance / 1e6).toFixed(1)}M`;
    setHeatFill('puellFill', puellMultiple.risk);
  }
  if (deltaCap?.hasData) {
    const capBillions = (deltaCap.value || 0) / 1e9;
    $('deltaCapValue').textContent = deltaCap.deltaPrice > 0 ? fmtPrice(deltaCap.deltaPrice) : `$${capBillions.toFixed(1)}B`;
    $('deltaCapValue').className = 'onchain-value ' + deltaCap.signal;
    const ratioStr = deltaCap.ratio != null && isFinite(deltaCap.ratio) ? `${deltaCap.ratio.toFixed(2)}× Price/Delta` : 'Delta floor';
    $('deltaCapSub').textContent = `${ratioStr} · Cap $${capBillions.toFixed(1)}B`;
    setHeatFill('deltaCapFill', deltaCap.risk);
  } else {
    $('deltaCapValue').textContent = '—';
    $('deltaCapSub').textContent = 'CoinMetrics API unavailable';
  }
  if (nupl?.realizedPrice) {
    const prem = ((price - nupl.realizedPrice) / nupl.realizedPrice) * 100;
    $('realizedPriceValue').textContent = fmtPrice(nupl.realizedPrice);
    $('realizedPriceSub').textContent = `Price ${prem >= 0 ? '+' : ''}${prem.toFixed(1)}% vs Realized`;
  }
  if (txCount?.hasData) {
    $('txCountValue').textContent = fmtCompact(txCount.value);
    $('txCountValue').className = 'onchain-value ' + txCount.signal;
    $('txCountSub').textContent = `30d avg: ${fmtCompact(txCount.avg30d)}`;
  }
  if (chainStats) {
    $('feesValue').textContent = chainStats.totalFeesBtc.toFixed(1) + ' BTC';
    $('feesSub').textContent = `${chainStats.nTx.toLocaleString()} tx (24h)`;
  }

  // Section 3: Halving & Mining
  const phaseEl = $('halvingPhase');
  phaseEl.textContent = halving.zone;
  phaseEl.className = 'halving-phase ' + riskClass(halving.risk);
  $('halvingWeeks').textContent = `${halving.weeksSince} (${halving.daysSince}d)`;
  $('halvingNextZone').textContent = halving.distanceLabel;
  $('halvingLastDate').textContent = halving.lastHalvingDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  $('halvingWeekLabel').textContent = `Week ${halving.weeksSince} of ${halving.totalWeeks} · ${halving.distanceLabel}`;

  document.querySelectorAll('.halving-card').forEach(c => { c.className = 'halving-card'; });
  phaseEl.closest('.halving-card')?.classList.add(halving.zoneClass);

  const tw = halving.totalWeeks;
  $('htSegmentEarly').style.left = '0%';
  $('htSegmentEarly').style.width = ((halving.profitStartWeek / tw) * 100) + '%';
  $('htSegmentProfit').style.left = ((halving.profitStartWeek / tw) * 100) + '%';
  $('htSegmentProfit').style.width = (((halving.profitEndWeek - halving.profitStartWeek) / tw) * 100) + '%';
  $('htSegmentDistribution').style.left = ((halving.profitEndWeek / tw) * 100) + '%';
  $('htSegmentDistribution').style.width = (((halving.dcaStartWeek - halving.profitEndWeek) / tw) * 100) + '%';
  $('htSegmentDca').style.left = ((halving.dcaStartWeek / tw) * 100) + '%';
  $('htSegmentDca').style.width = (((tw - halving.dcaStartWeek) / tw) * 100) + '%';

  document.querySelectorAll('.ht-segment').forEach(s => s.classList.toggle('active', s.dataset.zone === halving.zoneClass));
  $('htMarker').style.left = halving.positionPct + '%';
  $('htMarkerBubble').textContent = 'W' + halving.weeksSince;

  if (hashRibbons?.hasData) {
    $('hashRibbonsSignal').textContent = `${hashRibbons.icon} ${hashRibbons.status}`;
    $('hrStatusIcon').textContent = hashRibbons.icon;
    $('hrStatusLabel').textContent = hashRibbons.status;
    $('hrStatusLabel').className = 'hr-status-label ' + hashRibbons.signal;
    $('hrSma30').textContent = (hashRibbons.sma30 / 1e18).toFixed(1) + ' EH/s';
    $('hrSma60').textContent = (hashRibbons.sma60 / 1e18).toFixed(1) + ' EH/s';
    $('hrDelta').textContent = (hashRibbons.deltaPct >= 0 ? '+' : '') + hashRibbons.deltaPct.toFixed(2) + '%';
    $('hrDelta').className = 'hashribbons-value ' + (hashRibbons.deltaPct >= 0 ? 'bullish' : 'bearish');

    const capFill = $('hrtCapitulation');
    if (hashRibbons.capitulationZones.length) {
      const z = hashRibbons.capitulationZones[hashRibbons.capitulationZones.length - 1];
      capFill.style.left = z.pctStart + '%';
      capFill.style.width = Math.max(2, z.pctEnd - z.pctStart) + '%';
      capFill.style.display = 'block';
    } else {
      capFill.style.display = 'none';
    }
    $('hrtMarker').style.left = '98%';

    const capLabel = document.querySelector('#hrHistory .hr-event:nth-child(1)');
    const recLabel = document.querySelector('#hrHistory .hr-event:nth-child(2)');
    if (capLabel) capLabel.className = 'hr-event' + (hashRibbons.isCapitulating && !hashRibbons.recovering ? ' active-capitulation' : '');
    if (recLabel) recLabel.className = 'hr-event' + (hashRibbons.recovering ? ' active-recovering' : '');
    $('hrRecoveredEvent').className = 'hr-event' + (hashRibbons.justRecovered ? ' active-recovered' : '');
    $('hrBuyEvent').className = 'hr-event' + (hashRibbons.justRecovered ? ' active-buy' : '');
  }

  if (difficultyData?.hasData) {
    const adj = difficultyData.adjustment;
    $('difficultyValue').textContent = (adj >= 0 ? '+' : '') + adj.toFixed(2) + '%';
    $('difficultyValue').className = 'hashribbons-value ' + difficultyData.signal;
    $('difficultySub').textContent = adj > 0 ? 'miners expanding' : adj < -1 ? 'miner stress' : 'stable';
  }
  $('hashValue').textContent = fmtHash(hashNum);
  $('hashSub').textContent = hashNum > 0 ? 'live network' : 'unavailable';

  // Section 4: Macro Liquidity (completely decoupled from chainStats!)
  if (realYieldSignal) {
    $('realYieldValue').textContent = realYieldSignal.value.toFixed(2) + '%';
    $('realYieldValue').className = 'onchain-value ' + realYieldSignal.signal;
    $('realYieldSub').textContent = `30d ${realYieldSignal.change30d >= 0 ? '+' : ''}${realYieldSignal.change30d.toFixed(2)}pp · 90d ${realYieldSignal.change90d >= 0 ? '+' : ''}${realYieldSignal.change90d.toFixed(2)}pp`;
  }
  if (m2Signal) {
    $('m2Value').textContent = '$' + (m2Signal.value / 1000).toFixed(1) + 'T';
    $('m2Value').className = 'onchain-value ' + m2Signal.signal;
    $('m2Sub').textContent = `YoY: ${m2Signal.yoyChange >= 0 ? '+' : ''}${m2Signal.yoyChange.toFixed(1)}%`;
  }
  if (fedSignal) {
    $('fedValue').textContent = '$' + (fedSignal.value / 1e6).toFixed(2) + 'T';
    $('fedValue').className = 'onchain-value ' + fedSignal.signal;
    $('fedSub').textContent = `4wk Δ: ${fedSignal.monthlyChange >= 0 ? '+' : ''}${fedSignal.monthlyChange.toFixed(2)}%`;
  }
  if (dxySignal) {
    $('dxyValue').textContent = dxySignal.value.toFixed(2);
    $('dxyValue').className = 'onchain-value ' + dxySignal.signal;
    $('dxySub').textContent = dxySignal.value > 105 ? 'Strong USD (headwind)' : dxySignal.value < 98 ? 'Weak USD (tailwind)' : 'Neutral USD';
  }

  // Section 5: Tactical Timing
  if (fearGreed) {
    $('fngValue').textContent = fearGreed.value;
    $('fngValue').className = 'onchain-value ' + fearGreed.signal;
    $('fngLabel').textContent = fearGreed.classification;
    $('fngTrend').textContent = `Trend ${fearGreed.trend >= 0 ? '+' : ''}${fearGreed.trend}`;
    $('fngFill').style.width = fearGreed.value + '%';
    $('fngFill').style.background = getCssVar(fearGreed.signal === 'bullish' ? '--green' : fearGreed.signal === 'bearish' ? '--red' : '--orange');
  }
  if (futuresData) {
    $('fundingValue').textContent = (futuresData.fundingRate * 100).toFixed(4) + '%';
    $('fundingValue').className = 'onchain-value ' + futuresData.frSignal;
    $('fundingSub').textContent = futuresData.frSignal === 'bearish' ? 'overheated longs' : futuresData.frSignal === 'bullish' ? 'short squeeze potential' : 'balanced';

    $('lsRatioValue').textContent = futuresData.lsRatio.toFixed(2);
    $('lsRatioValue').className = 'onchain-value ' + futuresData.lsSignal;
    $('lsRatioSub').textContent = futuresData.lsSignal === 'bearish' ? 'crowded longs' : futuresData.lsSignal === 'bullish' ? 'crowded shorts' : 'balanced';

    $('takerValue').textContent = futuresData.takerRatio.toFixed(3);
    $('takerValue').className = 'onchain-value ' + futuresData.takerSignal;
    $('takerSub').textContent = futuresData.takerSignal === 'bullish' ? 'buyers aggressive' : futuresData.takerSignal === 'bearish' ? 'sellers aggressive' : 'balanced';

    $('openInterestValue').textContent = (futuresData.openInterest / 1000).toFixed(1) + 'K BTC';
    $('openInterestSub').textContent = 'Binance Perp OI';
  }
  if (rsiDaily != null) {
    const cls = rsiDaily < 35 ? 'bullish' : rsiDaily > 70 ? 'bearish' : 'neutral';
    $('rsiDailyValue').textContent = rsiDaily.toFixed(1);
    $('rsiDailyValue').className = 'onchain-value ' + cls;
    $('rsiDailySub').textContent = rsiDaily < 35 ? 'Oversold' : rsiDaily > 70 ? 'Overbought' : 'Neutral';
  }
  if (rsiWeekly != null) {
    const cls = rsiWeekly < 40 ? 'bullish' : rsiWeekly > 75 ? 'bearish' : 'neutral';
    $('rsiWeeklyValue').textContent = rsiWeekly.toFixed(1);
    $('rsiWeeklyValue').className = 'onchain-value ' + cls;
    $('rsiWeeklySub').textContent = rsiWeekly < 40 ? 'Cycle Oversold' : rsiWeekly > 75 ? 'Cycle Overbought' : 'Neutral';
  }
  if (divergence) {
    $('divergenceValue').textContent = divergence.bullish ? 'Bullish' : divergence.bearish ? 'Bearish' : 'None';
    $('divergenceValue').className = 'onchain-value ' + (divergence.bullish ? 'bullish' : divergence.bearish ? 'bearish' : 'neutral');
    $('divergenceSub').textContent = '25d Daily RSI Pivot Scan';
  }
  if (globalData?.data) {
    const dom = globalData.data.market_cap_percentage.btc;
    const cls = dom > 60 ? 'bullish' : dom < 45 ? 'bearish' : 'neutral';
    $('dominanceValue').textContent = dom.toFixed(2) + '%';
    $('dominanceValue').className = 'onchain-value ' + cls;
    $('dominanceSub').textContent = `Total Cap: $${(globalData.data.total_market_cap.usd / 1e12).toFixed(2)}T`;
  }
  if (usdtDominance) {
    $('usdtDomValue').textContent = usdtDominance.dominance.toFixed(2) + '%';
    $('usdtDomValue').className = 'onchain-value ' + usdtDominance.signal;
    $('usdtDomSub').textContent = `$${(usdtDominance.usdtMC / 1e9).toFixed(1)}B USDT cap`;
  }
  $('mempoolValue').textContent = mempoolCount != null ? mempoolCount.toLocaleString() : '—';
  $('mempoolSub').textContent = mempoolCount != null ? 'pending transactions' : 'unavailable';
}

// ===== WEIGHTS PANEL =====
function renderWeightsPanel() {
  const w = getWeights();
  const container = $('weightsPanel');
  if (!container) return;
  const items = [
    { key: 'onchain', label: 'On-Chain Valuation' },
    { key: 'cycleModels', label: 'Cycle Price Models' },
    { key: 'halvingMining', label: 'Halving & Mining' },
    { key: 'macro', label: 'Macro Liquidity' },
  ];
  container.innerHTML = items.map(item => {
    const val = w[item.key] ?? DEFAULT_WEIGHTS[item.key];
    return `<div class="weight-item">
      <div class="weight-item-top">
        <span class="weight-label">${item.label}</span>
        <span class="weight-value" id="wv-${item.key}">${val}</span>
      </div>
      <input type="range" class="weight-slider" data-key="${item.key}" min="0" max="50" value="${val}" aria-label="${item.label} weight" aria-valuetext="${val}">
    </div>`;
  }).join('');

  container.querySelectorAll('.weight-slider').forEach(sl => {
    sl.addEventListener('input', () => {
      const next = getWeights();
      next[sl.dataset.key] = parseInt(sl.value, 10);
      saveWeights(next);
      sl.setAttribute('aria-valuetext', sl.value);
      const valEl = $('wv-' + sl.dataset.key);
      if (valEl) valEl.textContent = sl.value;
      recomputeAndRenderCycleVerdict();
    });
  });
}

// ===== TRADINGVIEW =====
function initTradingView() {
  if (typeof TradingView === 'undefined') { setTimeout(initTradingView, 500); return; }
  const container = $('tv-chart');
  if (!container) return;
  container.innerHTML = '';
  const theme = getCurrentTheme();
  new TradingView.widget({
    container_id: 'tv-chart',
    symbol: 'BINANCE:BTCUSDT',
    interval: 'W',
    timezone: 'Etc/UTC',
    style: '1',
    autosize: true,
    locale: 'en',
    enable_publishing: false,
    hide_side_toolbar: false,
    allow_symbol_change: false,
    studies: ['MASimple@tv-basicstudies', 'RSI@tv-basicstudies'],
    disabled_features: ['use_localstorage_for_settings'],
    theme,
    toolbar_bg: getCssVar('--bg-card'),
    overrides: {
      'paneProperties.background': getCssVar('--bg-chart'),
      'paneProperties.vertGridProperties.color': getCssVar('--grid-color'),
      'paneProperties.horzGridProperties.color': getCssVar('--grid-color'),
      'scalesProperties.textColor': getCssVar('--text-muted'),
    },
  });
}

// ===== MAIN REFRESH =====
async function refreshDashboard(forceSlow = false) {
  const btn = $('refreshBtn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="refresh-icon" style="display:inline-block;animation:spin 0.6s linear infinite">⟳</span>';
  }

  try {
    const [
      priceRes, globalRes, usdtRes, fearGreedRes, hash3dRes, mempoolRes, futuresRes,
      dailyRes, weeklyRes, onchainRes, hr3mRes, m2Res, fedRes, realYieldRes, dxyRes, chainRes,
    ] = await Promise.allSettled([
      fetchBTCPrice(),
      fetchGlobal(),
      fetchUSDTData(),
      fetchFearGreed(),
      fetchHashRate3D(),
      fetchMempoolSafe(),
      fetchFuturesData(),
      cachedSlowFetch('dailyCandles', () => fetchDailyCandles(1500), forceSlow),
      cachedSlowFetch('weeklyCandles', () => fetchWeeklyCandles(500), forceSlow),
      cachedSlowFetch('onchain', fetchOnChain, forceSlow),
      cachedSlowFetch('hr3mFull', fetchHashRate3MFull, forceSlow),
      cachedSlowFetch('m2', () => fetchFredSeries('M2SL'), forceSlow),
      cachedSlowFetch('fed', () => fetchFredSeries('WALCL'), forceSlow),
      cachedSlowFetch('realYield', () => fetchFredSeries('DFII10'), forceSlow),
      cachedSlowFetch('dxy', fetchDXY, forceSlow),
      cachedSlowFetch('chainStats', fetchChainStats, forceSlow),
    ]);

    if (priceRes.status !== 'fulfilled' || !priceRes.value?.price) {
      throw new Error('Price feed unavailable');
    }

    const { price, change24h } = priceRes.value;
    const globalData = globalRes.status === 'fulfilled' ? globalRes.value : null;
    const usdtData = usdtRes.status === 'fulfilled' ? usdtRes.value : null;
    const fearGreed = calcFearGreed(fearGreedRes.status === 'fulfilled' ? fearGreedRes.value : null);
    const hashNum = hash3dRes.status === 'fulfilled' ? hash3dRes.value : 0;
    const mempoolCount = mempoolRes.status === 'fulfilled' && mempoolRes.value?.count != null ? mempoolRes.value.count : null;
    const futuresData = futuresRes.status === 'fulfilled' ? futuresRes.value : null;

    const dailyCandles = dailyRes.status === 'fulfilled' && dailyRes.value ? dailyRes.value : [];
    const weeklyCandles = weeklyRes.status === 'fulfilled' && weeklyRes.value ? weeklyRes.value : [];
    const dailyPrices = dailyCandles.map(c => c.c);
    const weeklyPrices = weeklyCandles.map(c => c.c);

    const onchainData = onchainRes.status === 'fulfilled' ? onchainRes.value : null;
    const hr3mFull = hr3mRes.status === 'fulfilled' ? hr3mRes.value : null;
    const m2Signal = calcM2Signal(m2Res.status === 'fulfilled' ? m2Res.value : null);
    const fedSignal = calcFedBalanceSignal(fedRes.status === 'fulfilled' ? fedRes.value : null);
    const realYieldSignal = calcRealYieldSignal(realYieldRes.status === 'fulfilled' ? realYieldRes.value : null);
    const dxySignal = calcDXYSignal(dxyRes.status === 'fulfilled' ? dxyRes.value : null);
    const chainStats = chainRes.status === 'fulfilled' ? chainRes.value : null;

    // On-Chain (CoinMetrics primary, 4yr MA proxy fallback)
    let mvrv, nupl, puellMultiple, deltaCap, txCount;
    if (onchainData?.success) {
      const m = onchainData.metrics;
      const zVal = m.mvrvZScore?.value;
      mvrv = {
        hasData: zVal != null && isFinite(zVal),
        value: zVal,
        mvrv: m.mvrv?.value,
        signal: m.mvrvZScore?.signal || 'neutral',
        risk: scoreMVRVZ(zVal),
        source: 'CoinMetrics',
      };
      const nVal = m.nupl?.value;
      nupl = {
        hasData: nVal != null && isFinite(nVal),
        ratio: nVal,
        valuePct: nVal != null ? nVal * 100 : null,
        realizedPrice: m.nupl?.realizedPrice,
        label: m.nupl?.label,
        signal: m.nupl?.signal || 'neutral',
        risk: scoreNUPL(nVal),
        source: 'CoinMetrics',
      };
      const pVal = m.puellMultiple?.value;
      puellMultiple = {
        hasData: pVal != null && pVal > 0,
        value: pVal,
        todayIssuance: m.puellMultiple?.todayIssuance || 0,
        avgIssuance: m.puellMultiple?.avgIssuance || 0,
        signal: m.puellMultiple?.signal || 'neutral',
        risk: scorePuell(pVal),
        source: 'CoinMetrics',
      };
      const dcRatio = m.deltaCap?.ratio;
      deltaCap = {
        hasData: m.deltaCap?.value != null && dcRatio != null && isFinite(dcRatio),
        value: m.deltaCap?.value,
        deltaPrice: m.deltaCap?.deltaPrice || 0,
        ratio: dcRatio,
        signal: m.deltaCap?.signal || 'neutral',
        risk: scoreDeltaRatio(dcRatio),
      };
      txCount = {
        hasData: (m.txCount?.value || 0) > 0,
        value: m.txCount?.value || 0,
        avg30d: m.txCount?.avg30d || 0,
        signal: m.txCount?.signal || 'neutral',
      };
    } else {
      mvrv = calcMVRVZProxy(dailyPrices, price);
      nupl = calcNUPLProxy(dailyPrices, price);
      puellMultiple = calcPuellProxy(dailyCandles);
      deltaCap = { hasData: false, risk: null };
      txCount = { hasData: false };
    }

    // Cycle Price Models
    const wma200 = calc200WMA(weeklyCandles, price);
    const piCycle = calcPiCycle(dailyPrices);
    const ma2y = calc2YMultiplier(dailyPrices, price);
    const mayer = calcMayerMultiple(dailyPrices, price);
    const powerLaw = calcPowerLaw(price);
    const athDrawdown = calcATHDrawdown(weeklyCandles, price);

    // Halving & Mining (single 3M hashrate fetch shared)
    const halving = calcHalvingCycle();
    const hashRibbons = calcHashRibbons(hr3mFull?.hashrates || []);
    const difficultyData = calcDifficultyFromSeries(hr3mFull?.difficulty || []);

    // Tactical indicators (separate from Cycle Risk)
    const rsiDaily = calcRSI(dailyPrices, 14);
    const rsiWeekly = calcRSI(weeklyPrices, 14);
    const divergence = calcDivergence(dailyPrices);
    const usdtDominance = calcUSDTDominance(usdtData, globalData);

    const state = {
      price, change24h,
      lastUpdated: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      mvrv, nupl, puellMultiple, deltaCap, txCount, chainStats,
      wma200, piCycle, ma2y, mayer, powerLaw, athDrawdown,
      halving, hashRibbons, difficultyData, hashNum,
      realYieldSignal, m2Signal, fedSignal, dxySignal,
      fearGreed, futuresData, rsiDaily, rsiWeekly, divergence,
      globalData, usdtDominance, mempoolCount,
    };

    state.verdict = calcCycleRisk(state, getWeights());
    state.tactical = calcTacticalTiming({ fearGreed, rsiDaily, rsiWeekly, divergence, futuresData, usdtDominance });
    state.feedHealth = computeFeedHealth([
      { name: 'Price', ok: true, fallback: priceRes.value.source !== 'CoinPaprika' },
      { name: 'Global Cap', ok: Boolean(globalData) },
      { name: 'USDT Cap', ok: Boolean(usdtData) },
      { name: 'Fear & Greed', ok: Boolean(fearGreed) },
      { name: 'Hashrate 3D', ok: hashNum > 0 },
      { name: 'Mempool', ok: mempoolCount != null },
      { name: 'Binance Futures', ok: Boolean(futuresData) },
      { name: 'Daily Candles', ok: dailyCandles.length > 0 },
      { name: 'Weekly Candles', ok: weeklyCandles.length > 0 },
      { name: 'On-Chain', ok: Boolean(onchainData?.success), fallback: !onchainData?.success && dailyPrices.length >= 365 },
      { name: 'Hash Ribbons', ok: Boolean(hr3mFull?.hashrates?.length) },
      { name: 'FRED M2', ok: Boolean(m2Signal) },
      { name: 'FRED WALCL', ok: Boolean(fedSignal) },
      { name: 'FRED DFII10', ok: Boolean(realYieldSignal) },
      { name: 'Forex DXY', ok: Boolean(dxySignal) },
      { name: 'Chain Stats', ok: Boolean(chainStats) },
    ]);

    lastDashboardState = state;
    renderUI(state);
    renderFeedHealth(state.feedHealth);
    notifyVerdictChange(state.verdict.action, state.verdict.cycleRisk);

    saveHistory({
      time: Date.now(),
      price,
      risk: state.verdict.cycleRisk,
      action: state.verdict.action,
      zoneClass: state.verdict.zoneClass,
      mvrvZ: mvrv?.hasData ? mvrv.value : null,
      nuplPct: nupl?.hasData ? nupl.valuePct : null,
      wma200Mult: wma200?.hasData ? wma200.multiple : null,
      tactical: state.tactical.label,
    }, forceSlow);
    renderHistory();

    if (forceSlow) showToast('neutral', 'Refreshed', 'All live, on-chain & macro caches updated');
  } catch (err) {
    console.error('Refresh failed:', err);
    if ($('priceValue')) $('priceValue').textContent = 'Error';
    if ($('cycleActionValue')) {
      $('cycleActionValue').textContent = 'ERROR';
      $('cycleActionValue').className = 'metric-signal waiting';
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<span class="refresh-icon">⟳</span>';
    }
  }
}

// ===== AUTO-REFRESH WITH TAB VISIBILITY PAUSE =====
function startAutoRefresh() {
  stopAutoRefresh();
  autoRefreshTimer = setInterval(() => {
    if (!document.hidden) refreshDashboard(false);
  }, LIVE_REFRESH_MS);
}
function stopAutoRefresh() {
  if (autoRefreshTimer) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
}

// ===== NATIVE DIALOG & KEYBOARD SHORTCUTS =====
function toggleHelpDialog() {
  const dlg = $('helpModal');
  if (!dlg) return;
  if (dlg.open) dlg.close();
  else dlg.showModal();
}

function setupHelpDialogFallback() {
  const dlg = $('helpModal');
  if (!dlg || typeof HTMLDialogElement === 'undefined' || 'closedBy' in HTMLDialogElement.prototype) return;
  const outside = (e) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dlg.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
  dlg.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e)) dlg.close(); });
}

function setupKeyboardShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
    if (e.key === 'r' || e.key === 'R') refreshDashboard(true);
    else if (e.key === 'f' || e.key === 'F') $('fullscreenBtn')?.click();
    else if (e.key === '?' || e.key === '/') toggleHelpDialog();
  });
}

// ===== BOOTSTRAP (BROWSER ONLY) =====
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  $('refreshBtn')?.addEventListener('click', () => refreshDashboard(true));
  $('alertsBtn')?.addEventListener('click', toggleAlerts);
  $('exportHistoryBtn')?.addEventListener('click', exportHistoryCSV);
  $('clearHistoryBtn')?.addEventListener('click', clearHistory);
  $('resetWeightsBtn')?.addEventListener('click', () => {
    saveWeights(resetWeights());
    renderWeightsPanel();
    recomputeAndRenderCycleVerdict();
    showToast('neutral', 'Weights Reset', 'Restored 35 / 30 / 20 / 15 defaults');
  });

  $('fullscreenBtn')?.addEventListener('click', () => {
    const el = $('tvSection');
    if (!el) return;
    if (el.requestFullscreen) el.requestFullscreen();
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  });

  const kbdHint = document.createElement('button');
  kbdHint.type = 'button';
  kbdHint.className = 'kbd-hint';
  kbdHint.innerHTML = 'Press <kbd>?</kbd> for shortcuts';
  kbdHint.addEventListener('click', toggleHelpDialog);
  document.body.appendChild(kbdHint);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopAutoRefresh();
    else startAutoRefresh();
  });

  window.addEventListener('themechange', initTradingView);

  initThemeSwitcher();
  updateAlertsButtonUI();
  renderWeightsPanel();
  renderHistory();
  setupHelpDialogFallback();
  setupKeyboardShortcuts();
  initTradingView();
  startAutoRefresh();
  refreshDashboard(false);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    API,
    DEFAULT_WEIGHTS,
    HALVING_ZONES,
    HISTORY_MIN_INTERVAL_MS,
    lerpScore,
    escapeHtml,
    findValueDaysAgo,
    scoreMVRVZ,
    scoreNUPL,
    scorePuell,
    scoreDeltaRatio,
    calcMVRVZProxy,
    calcNUPLProxy,
    calcPuellProxy,
    calcRSI,
    calcFearGreed,
    calcDivergence,
    calcUSDTDominance,
    computeDXYFromRates,
    calcDXYSignal,
    calc200WMA,
    calcPiCycle,
    calc2YMultiplier,
    calcMayerMultiple,
    calcPowerLaw,
    calcATHDrawdown,
    calcHalvingCycle,
    calcHashRibbons,
    calcDifficultyFromSeries,
    calcRealYieldSignal,
    calcM2Signal,
    calcFedBalanceSignal,
    calcCycleRisk,
    calcTacticalTiming,
    getCycleVerdictMeta,
    shouldSaveHistory,
    computeFeedHealth,
  };
}
