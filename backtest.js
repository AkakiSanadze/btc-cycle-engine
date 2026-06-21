#!/usr/bin/env node
/**
 * BTC Signal Dashboard — Backtest Engine
 * 
 * Downloads 5 years of daily BTC candles from Binance,
 * runs the composite signal calc on each day,
 * and evaluates: signal accuracy, optimal weights, P&L.
 * 
 * Usage: node backtest.js
 */

const https = require('https');

// ===== Download historical data =====
function fetchJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch(e) { reject(e); } });
    }).on('error', reject);
  });
}

async function downloadHistory() {
  // Get 2 batches of 1000 daily candles = ~2000 days (~5.5 years)
  const now = Date.now();
  const batch1Start = now - 2000 * 86400000;
  
  console.log('Downloading batch 1 (older)...');
  const batch1 = await fetchJSON(`https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=1000&startTime=${batch1Start}`);
  console.log(`  Got ${batch1.length} candles: ${new Date(batch1[0][0]).toISOString().slice(0,10)} → ${new Date(batch1[batch1.length-1][0]).toISOString().slice(0,10)}`);
  
  console.log('Downloading batch 2 (recent)...');
  const batch2Start = batch1[batch1.length - 1][0] + 86400000;
  const batch2 = await fetchJSON(`https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=1000&startTime=${batch2Start}`);
  console.log(`  Got ${batch2.length} candles: ${new Date(batch2[0][0]).toISOString().slice(0,10)} → ${new Date(batch2[batch2.length-1][0]).toISOString().slice(0,10)}`);
  
  // Combine and deduplicate
  const all = [...batch1, ...batch2];
  const seen = new Set();
  const candles = all.filter(c => {
    if (seen.has(c[0])) return false;
    seen.add(c[0]);
    return true;
  }).sort((a, b) => a[0] - b[0]);
  
  // Convert to {t, o, h, l, c, v}
  return candles.map(c => ({
    t: c[0], o: parseFloat(c[1]), h: parseFloat(c[2]),
    l: parseFloat(c[3]), c: parseFloat(c[4]), v: parseFloat(c[5])
  }));
}

// ===== Simplified indicator calculations (from script.js) =====
function clamp(v, mn, mx) { return Math.max(mn, Math.min(mx, v)); }
function round(v) { return Math.round(v); }

function calcSMA(prices, len) {
  if (prices.length < len) return null;
  return prices.slice(-len).reduce((a, b) => a + b, 0) / len;
}
function calcEMA(prices, len) {
  if (prices.length < len) return null;
  const k = 2 / (len + 1);
  let ema = prices.slice(0, len).reduce((a, b) => a + b, 0) / len;
  for (let i = len; i < prices.length; i++) ema = prices[i] * k + ema * (1 - k);
  return ema;
}
function calcRSI(prices, len = 14) {
  if (prices.length < len + 1) return null;
  let gains = 0, losses = 0;
  for (let i = prices.length - len; i < prices.length; i++) {
    const ch = prices[i] - prices[i - 1];
    if (ch > 0) gains += ch; else losses -= ch;
  }
  const avgG = gains / len, avgL = losses / len;
  if (avgL === 0) return 100;
  return 100 - (100 / (1 + avgG / avgL));
}
function calcStoch(prices, len = 14) {
  if (prices.length < len) return null;
  const slice = prices.slice(-len);
  const hi = Math.max(...slice), lo = Math.min(...slice);
  if (hi === lo) return 50;
  return ((prices[prices.length - 1] - lo) / (hi - lo)) * 100;
}
function calcATR(prices, len = 14) {
  if (prices.length < len + 1) return null;
  const trs = [];
  for (let i = 1; i < prices.length; i++) trs.push(Math.abs(prices[i] - prices[i - 1]));
  return trs.slice(-len).reduce((a, b) => a + b, 0) / len;
}
function calcMACD(prices, fast = 12, slow = 26, signal = 9) {
  if (prices.length < slow + signal) return null;
  const emaFast = calcEMA(prices, fast);
  const emaSlow = calcEMA(prices, slow);
  if (!emaFast || !emaSlow) return null;
  const macd = emaFast - emaSlow;
  // Simplified signal line
  const macdHist = [];
  for (let i = slow; i < prices.length; i++) {
    const ef = calcEMA(prices.slice(0, i + 1), fast);
    const es = calcEMA(prices.slice(0, i + 1), slow);
    if (ef && es) macdHist.push(ef - es);
  }
  const signalLine = macdHist.length >= signal ? macdHist.slice(-signal).reduce((a, b) => a + b, 0) / signal : macd;
  return { macd, signal: signalLine };
}
function calcCCI(prices, len = 20) {
  if (prices.length < len) return null;
  const sma = calcSMA(prices, len);
  if (!sma) return null;
  const meanDev = prices.slice(-len).reduce((s, p) => s + Math.abs(p - sma), 0) / len;
  if (meanDev === 0) return 0;
  return (prices[prices.length - 1] - sma) / (0.015 * meanDev);
}

// ===== Indicators (simplified for backtest) =====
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

function calcFractalHarmonic(prices) {
  const slow = 20, sigLen = 9;
  if (prices.length < slow + sigLen + 5) return { value: 50, signal: 'neutral' };
  const macd = calcMACD(prices, 5, slow, sigLen);
  const rsi = calcRSI(prices, 14) || 50;
  const cci = calcCCI(prices, 20) || 0;
  const hi = Math.max(...prices.slice(-20)), lo = Math.min(...prices.slice(-20));
  const fd = hi !== lo ? ((prices[prices.length - 1] - lo) / (hi - lo)) * 100 : 50;
  const macdNorm = macd && macd.signal != null ? clamp((macd.macd - macd.signal) * 100 + 50, 0, 100) : 50;
  const cciNorm = clamp((cci + 100) / 2, 0, 100);
  const v = (macdNorm * 0.3) + (rsi * 0.25) + (cciNorm * 0.25) + (fd * 0.2);
  return { value: clamp(v, 0, 100), signal: v < 35 ? 'bullish' : v > 65 ? 'bearish' : 'neutral' };
}

function calcBoilingPoint(prices, volumes) {
  if (prices.length < 50 || !volumes || volumes.length < 20) return { value: 50, signal: 'neutral' };
  const ema14 = calcEMA(prices, 14) || prices[prices.length - 1];
  const priceTrend = ((prices[prices.length - 1] - ema14) / ema14) * 100;
  const volRsi = calcRSI(volumes, 14) || 50;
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
  const vC = (volRsi / 100) * 25;
  const pC = (Math.min(Math.abs(priceTrend), 100) / 100) * (priceTrend > 0 ? 25 : 10);
  const mC = (Math.min(Math.abs(marketTrend), 100) / 100) * 20;
  const bp = Math.min(100, aN + vC + pC + mC);
  return { value: bp, signal: bp < 35 ? 'bullish' : bp > 65 ? 'bearish' : 'neutral' };
}

function calcConfluence(prices) {
  if (prices.length < 26) return { value: 50, signal: 'neutral' };
  const rsi = calcRSI(prices, 14) || 50;
  const macd = calcMACD(prices, 12, 26, 9);
  const macdNorm = macd && macd.signal != null ? clamp((macd.macd - macd.signal) / prices[prices.length - 1] * 1000 + 50, 0, 100) : 50;
  const stoch = calcStoch(prices, 14) || 50;
  const cci = calcCCI(prices, 20) || 0;
  const dmiNorm = clamp((cci + 100) / 2, 0, 100);
  const combined = (rsi * 0.2 + macdNorm * 0.2 + stoch * 0.2 + dmiNorm * 0.2 + 50 * 0.2);
  return { value: clamp(combined, 0, 100), signal: combined < 30 ? 'bullish' : combined > 70 ? 'bearish' : 'neutral' };
}

function calcMomentum(prices) {
  if (prices.length < 30) return { value: 50, signal: 'neutral' };
  const rsi = calcRSI(prices, 14) || 50;
  const ema10 = calcEMA(prices, 10) || prices[prices.length - 1];
  const ema30 = calcEMA(prices, 30) || prices[prices.length - 1];
  const trend = ema10 > ema30 ? 1 : -1;
  const v = 50 + trend * (rsi - 50) * 0.5;
  return { value: clamp(v, 0, 100), signal: v < 35 ? 'bearish' : v > 65 ? 'bullish' : 'neutral' };
}

function calcUVOV(prices) {
  const sma = calcSMA(prices, 20);
  if (!sma) return { value: 50, signal: 'neutral', raw: 0 };
  const uv = 100 * (prices[prices.length - 1] - sma) / sma;
  return { value: clamp(uv + 100, 0, 100), signal: uv > 50 ? 'bearish' : uv < -50 ? 'bullish' : 'neutral', raw: uv };
}

function calcPiCycle(prices) {
  if (prices.length < 350) return { value: 50, signal: 'neutral', ratio: 0, above: false, distFromMultiplier: 0 };
  const sma111 = calcSMA(prices, 111);
  const sma350 = calcSMA(prices, 350);
  if (!sma111 || !sma350) return { value: 50, signal: 'neutral', ratio: 0, above: false, distFromMultiplier: 0 };
  const multiplierLine = sma350 * 2;
  const ratio = sma111 / multiplierLine;
  let signal = 'neutral';
  if (sma111 >= multiplierLine) signal = 'bearish';
  else if (sma111 < sma350) signal = 'bullish';
  const distFromMultiplier = multiplierLine > 0 ? ((sma111 - multiplierLine) / multiplierLine) * 100 : 0;
  return { value: clamp(ratio * 50, 0, 100), signal, ratio, above: sma111 >= multiplierLine, distFromMultiplier };
}

const HALVINGS = [
  { date: new Date('2012-11-28') },
  { date: new Date('2016-07-09') },
  { date: new Date('2020-05-11') },
  { date: new Date('2024-04-20') },
];
const HALVING_INTERVAL_DAYS = 1461;

function calcHalvingCycle() {
  const now = new Date();
  const last = HALVINGS[HALVINGS.length - 1];
  const daysSince = Math.floor((now - last.date) / 86400000);
  const weeksSince = Math.floor(daysSince / 7);
  let signal;
  if (weeksSince < 45) signal = 'bullish';
  else if (weeksSince < 85) signal = 'neutral';
  else if (weeksSince < 140) signal = 'bearish';
  else signal = 'bullish';
  return { signal, weeksSince, positionPct: Math.min(100, (weeksSince / 208) * 100) };
}

function calcDivergence(prices) {
  if (prices.length < 50) return { bullish: false, bearish: false };
  const rsi = calcRSI(prices, 14) || 50;
  const rsi30 = calcRSI(prices.slice(0, prices.length - 30), 14) || 50;
  const price30 = prices[prices.length - 31];
  const priceNow = prices[prices.length - 1];
  const bullish = priceNow < price30 && rsi > rsi30;
  const bearish = priceNow > price30 && rsi < rsi30;
  return { bullish, bearish };
}

// ===== Composite signal (mirrors script.js logic) =====
function calcRecommendation(indicators, w) {
  let totalScore = 0, maxPossible = 0;
  const add = (name, signal, weight, strength = 1) => {
    const s = clamp(strength, 0, 1);
    maxPossible += weight;
    if (signal === 'bullish') totalScore += weight * s;
    else if (signal === 'bearish') totalScore -= weight * s;
  };
  const addGroup = (name, members, groupWeight) => {
    maxPossible += groupWeight;
    const active = members.filter(m => m.signal !== 'neutral' && m.strength > 0);
    if (active.length === 0) return;
    const bullCount = active.filter(m => m.signal === 'bullish').length;
    const bearCount = active.filter(m => m.signal === 'bearish').length;
    const avgStrength = active.reduce((s, m) => s + m.strength, 0) / active.length;
    let groupSignal = 'neutral';
    if (bullCount > bearCount) groupSignal = 'bullish';
    else if (bearCount > bullCount) groupSignal = 'bearish';
    const contribution = groupSignal === 'bullish' ? groupWeight * avgStrength : groupSignal === 'bearish' ? -(groupWeight * avgStrength) : 0;
    totalScore += contribution;
  };
  const sFromVal = (v, mid = 50) => clamp(Math.abs(v - mid) / mid, 0, 1);

  // TA group
  addGroup('TA', [
    { name: 'EFV', signal: indicators.efv.signal, strength: sFromVal(indicators.efv.value) },
    { name: 'Harmonic', signal: indicators.harmonic.signal, strength: sFromVal(indicators.harmonic.value) },
    { name: 'Confluence', signal: indicators.confluence.signal, strength: sFromVal(indicators.confluence.value) },
  ], w.taGroup || 24);
  add('Boiling', indicators.boiling.signal, w.boiling, sFromVal(indicators.boiling.value));
  add('Momentum', indicators.momentum.signal, w.momentum, sFromVal(indicators.momentum.value));

  const uvStr = clamp(Math.abs(indicators.uvov.raw) / 100, 0, 1);
  if (indicators.uvov.raw < -50) add('UV-OV', 'bullish', w.uvov, uvStr);
  else if (indicators.uvov.raw > 50) add('UV-OV', 'bearish', w.uvov, uvStr);
  else add('UV-OV', 'neutral', w.uvov);

  add('Halving', indicators.halving.signal, w.halving, 0.8);
  add('F&G', indicators.fearGreed.signal, w.fearGreed, sFromVal(indicators.fearGreed.value));

  const rsiStr = sFromVal(indicators.rsi);
  if (indicators.rsi < 35) add('RSI', 'bullish', w.rsi, rsiStr);
  else if (indicators.rsi > 65) add('RSI', 'bearish', w.rsi, rsiStr);
  else add('RSI', 'neutral', w.rsi);

  if (indicators.piCycle.above) {
    const str = clamp(Math.abs(indicators.piCycle.distFromMultiplier) / 10, 0.5, 1);
    totalScore -= 30 * str; maxPossible += 30;
  } else if (indicators.piCycle.ratio < 0.7) {
    totalScore += 20; maxPossible += 20;
  } else add('PiCycle', indicators.piCycle.signal, 10, sFromVal(indicators.piCycle.value));

  if (indicators.divergence.bullish) { totalScore += 20; maxPossible += 20; }
  else if (indicators.divergence.bearish) { totalScore -= 20; maxPossible += 20; }

  const norm = ((totalScore + maxPossible) / (maxPossible * 2)) * 100;
  let action;
  if (norm >= 58) action = 'BUY';
  else if (norm > 42) action = 'HOLD';
  else action = 'SELL';
  return { action, score: round(norm) };
}

// ===== Backtest =====
async function runBacktest() {
  console.log('=== BTC Signal Backtest ===\n');
  const candles = await downloadHistory();
  console.log(`\nTotal candles: ${candles.length} (${new Date(candles[0].t).toISOString().slice(0,10)} → ${new Date(candles[candles.length-1].t).toISOString().slice(0,10)})\n`);

  const prices = candles.map(c => c.c);
  const volumes = candles.map(c => c.v);

  // We need at least 350 days for Pi Cycle, use 400 as warmup
  const WARMUP = 400;
  if (candles.length < WARMUP + 30) {
    console.log('Not enough data for backtest.');
    return;
  }

  // Fear & Greed proxy: use RSI-based approximation
  // In real dashboard this comes from API, but for backtest we approximate
  function fakeFearGreed(prices) {
    const rsi = calcRSI(prices, 14) || 50;
    // F&G tends to track RSI but with more extremes
    const fg = clamp(rsi + (rsi - 50) * 0.5, 0, 100);
    let signal = 'neutral';
    if (fg < 30) signal = 'bullish';
    else if (fg > 70) signal = 'bearish';
    else if (fg < 40) signal = 'bullish';
    else if (fg > 60) signal = 'bearish';
    return { value: round(fg), signal };
  }

  // Run signal on each day starting from WARMUP
  const results = [];
  const DEFAULT_WEIGHTS = {
    taGroup: 24, boiling: 16, momentum: 10, uvov: 12, halving: 18,
    fearGreed: 8, rsi: 6, onchainCycle: 20, difficulty: 6, txCount: 8, twitter: 4,
  };

  for (let i = WARMUP; i < candles.length; i++) {
    const slice = prices.slice(0, i + 1);
    const volSlice = volumes.slice(0, i + 1);
    const date = new Date(candles[i].t);
    
    // Adjust halving date for historical data
    let halvingRef = HALVINGS[HALVINGS.length - 1];
    for (let h = HALVINGS.length - 1; h >= 0; h--) {
      if (date >= HALVINGS[h].date) { halvingRef = HALVINGS[h]; break; }
    }
    const daysSince = Math.floor((date - halvingRef.date) / 86400000);
    const weeksSince = Math.floor(daysSince / 7);
    let halvingSignal;
    if (weeksSince < 45) halvingSignal = 'bullish';
    else if (weeksSince < 85) halvingSignal = 'neutral';
    else if (weeksSince < 140) halvingSignal = 'bearish';
    else halvingSignal = 'bullish';

    const indicators = {
      efv: calcAdaptiveEFV(slice),
      harmonic: calcFractalHarmonic(slice),
      boiling: calcBoilingPoint(slice, volSlice),
      confluence: calcConfluence(slice),
      momentum: calcMomentum(slice),
      uvov: calcUVOV(slice),
      halving: { signal: halvingSignal },
      fearGreed: fakeFearGreed(slice),
      piCycle: calcPiCycle(slice),
      divergence: calcDivergence(slice),
      rsi: calcRSI(slice, 14) || 50,
    };

    const rec = calcRecommendation(indicators, DEFAULT_WEIGHTS);
    
    // Evaluate: what happened 7 days later?
    const futureIdx = Math.min(i + 7, candles.length - 1);
    const priceChange = ((candles[futureIdx].c - candles[i].c) / candles[i].c) * 100;
    
    results.push({
      date: date.toISOString().slice(0, 10),
      price: candles[i].c,
      signal: rec.action,
      score: rec.score,
      priceChange7d: priceChange,
    });
  }

  // ===== Analyze results =====
  console.log('=== Backtest Results ===\n');
  
  const buyResults = results.filter(r => r.signal === 'BUY');
  const holdResults = results.filter(r => r.signal === 'HOLD');
  const sellResults = results.filter(r => r.signal === 'SELL');
  
  function stats(arr, label) {
    if (arr.length === 0) return `${label}: 0 days`;
    const avg = arr.reduce((s, r) => s + r.priceChange7d, 0) / arr.length;
    const win = arr.filter(r => r.priceChange7d > 0).length;
    const loss = arr.filter(r => r.priceChange7d < 0).length;
    const winRate = (win / arr.length * 100).toFixed(1);
    const best = Math.max(...arr.map(r => r.priceChange7d)).toFixed(2);
    const worst = Math.min(...arr.map(r => r.priceChange7d)).toFixed(2);
    return `${label}: ${arr.length} days | avg 7d: ${avg.toFixed(2)}% | win rate: ${winRate}% | best: +${best}% | worst: ${worst}%`;
  }
  
  console.log(stats(buyResults, 'BUY '));
  console.log(stats(holdResults, 'HOLD'));
  console.log(stats(sellResults, 'SELL'));
  console.log();
  
  // Accuracy: BUY should be followed by positive price, SELL by negative
  const buyCorrect = buyResults.filter(r => r.priceChange7d > 0).length;
  const sellCorrect = sellResults.filter(r => r.priceChange7d < 0).length;
  const totalCorrect = buyCorrect + sellCorrect;
  const totalAction = buyResults.length + sellResults.length;
  const accuracy = totalAction > 0 ? (totalCorrect / totalAction * 100).toFixed(1) : '0';
  
  console.log(`=== Signal Accuracy: ${accuracy}% (${totalCorrect}/${totalAction} correct) ===\n`);

  // Score-based analysis: group by score ranges
  console.log('=== Score Range Analysis (7d forward return) ===');
  const ranges = [
    { min: 0, max: 30, label: '0-30 (strong SELL)' },
    { min: 30, max: 42, label: '30-42 (SELL)' },
    { min: 42, max: 50, label: '42-50 (weak HOLD)' },
    { min: 50, max: 58, label: '50-58 (strong HOLD)' },
    { min: 58, max: 70, label: '58-70 (BUY)' },
    { min: 70, max: 100, label: '70-100 (strong BUY)' },
  ];
  for (const range of ranges) {
    const subset = results.filter(r => r.score >= range.min && r.score < range.max);
    if (subset.length === 0) { console.log(`  ${range.label}: 0 days`); continue; }
    const avg = subset.reduce((s, r) => s + r.priceChange7d, 0) / subset.length;
    const winRate = (subset.filter(r => r.priceChange7d > 0).length / subset.length * 100).toFixed(1);
    console.log(`  ${range.label}: ${subset.length} days | avg 7d: ${avg > 0 ? '+' : ''}${avg.toFixed(2)}% | win: ${winRate}%`);
  }

  // P&L simulation: follow signals
  console.log('\n=== P&L Simulation (follow signals, 7d holding) ===');
  let pnl = 0, trades = 0, wins = 0;
  for (const r of results) {
    if (r.signal === 'BUY' && r.priceChange7d !== 0) {
      pnl += r.priceChange7d;
      trades++;
      if (r.priceChange7d > 0) wins++;
    } else if (r.signal === 'SELL' && r.priceChange7d !== 0) {
      pnl -= r.priceChange7d;
      trades++;
      if (r.priceChange7d < 0) wins++;
    }
  }
  const avgPnl = trades > 0 ? (pnl / trades).toFixed(2) : '0';
  const winRate = trades > 0 ? (wins / trades * 100).toFixed(1) : '0';
  console.log(`  Total trades: ${trades} | Total P&L: ${pnl > 0 ? '+' : ''}${pnl.toFixed(2)}% | Avg/trade: ${avgPnl}% | Win rate: ${winRate}%`);

  // Buy & Hold comparison
  const bhReturn = ((candles[candles.length - 1].c - candles[WARMUP].c) / candles[WARMUP].c * 100).toFixed(2);
  console.log(`  Buy & Hold: ${bhReturn}%`);
  console.log(`  Alpha: ${(pnl - parseFloat(bhReturn)).toFixed(2)}%`);

  // Monthly breakdown
  console.log('\n=== Monthly Breakdown ===');
  const monthly = {};
  for (const r of results) {
    const month = r.date.slice(0, 7);
    if (!monthly[month]) monthly[month] = { buys: 0, sells: 0, holds: 0, avgReturn: 0, count: 0 };
    if (r.signal === 'BUY') monthly[month].buys++;
    else if (r.signal === 'SELL') monthly[month].sells++;
    else monthly[month].holds++;
    monthly[month].avgReturn += r.priceChange7d;
    monthly[month].count++;
  }
  const sortedMonths = Object.keys(monthly).sort();
  // Show last 12 months
  const last12 = sortedMonths.slice(-12);
  for (const m of last12) {
    const d = monthly[m];
    console.log(`  ${m}: B:${d.buys} H:${d.holds} S:${d.sells} | avg 7d: ${(d.avgReturn / d.count).toFixed(2)}%`);
  }

  // Save results to file
  const fs = require('fs');
  fs.writeFileSync('backtest-results.json', JSON.stringify(results, null, 2));
  console.log('\nFull results saved to backtest-results.json');
}

runBacktest().catch(e => { console.error(e); process.exit(1); });
