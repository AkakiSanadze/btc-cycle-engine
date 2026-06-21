#!/usr/bin/env node
/**
 * Weight optimization — finds optimal weights via grid search
 * Tests ~500 weight combinations and picks the best by accuracy.
 */
const https = require('https');
const fs = require('fs');

function fetchJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch(e) { reject(e); } });
    }).on('error', reject);
  });
}

// Reuse all calc functions from backtest.js
function clamp(v, mn, mx) { return Math.max(mn, Math.min(mx, v)); }
function round(v) { return Math.round(v); }
function calcSMA(prices, len) { if (prices.length < len) return null; return prices.slice(-len).reduce((a, b) => a + b, 0) / len; }
function calcEMA(prices, len) { if (prices.length < len) return null; const k = 2 / (len + 1); let ema = prices.slice(0, len).reduce((a, b) => a + b, 0) / len; for (let i = len; i < prices.length; i++) ema = prices[i] * k + ema * (1 - k); return ema; }
function calcRSI(prices, len = 14) { if (prices.length < len + 1) return null; let g = 0, l = 0; for (let i = prices.length - len; i < prices.length; i++) { const ch = prices[i] - prices[i - 1]; if (ch > 0) g += ch; else l -= ch; } return l === 0 ? 100 : 100 - 100 / (1 + g / l); }
function calcStoch(prices, len = 14) { if (prices.length < len) return null; const s = prices.slice(-len); const hi = Math.max(...s), lo = Math.min(...s); return hi === lo ? 50 : ((prices[prices.length - 1] - lo) / (hi - lo)) * 100; }
function calcATR(prices, len = 14) { if (prices.length < len + 1) return null; const trs = []; for (let i = 1; i < prices.length; i++) trs.push(Math.abs(prices[i] - prices[i - 1])); return trs.slice(-len).reduce((a, b) => a + b, 0) / len; }
function calcMACD(prices, fast = 12, slow = 26, signal = 9) { if (prices.length < slow + signal) return null; const ef = calcEMA(prices, fast); const es = calcEMA(prices, slow); if (!ef || !es) return null; const macd = ef - es; const hist = []; for (let i = slow; i < prices.length; i++) { const a = calcEMA(prices.slice(0, i + 1), fast); const b = calcEMA(prices.slice(0, i + 1), slow); if (a && b) hist.push(a - b); } const sig = hist.length >= signal ? hist.slice(-signal).reduce((a, b) => a + b, 0) / signal : macd; return { macd, signal: sig }; }
function calcCCI(prices, len = 20) { if (prices.length < len) return null; const sma = calcSMA(prices, len); if (!sma) return null; const md = prices.slice(-len).reduce((s, p) => s + Math.abs(p - sma), 0) / len; return md === 0 ? 0 : (prices[prices.length - 1] - sma) / (0.015 * md); }

function calcAdaptiveEFV(prices) { const len = 21; if (prices.length < len + 1) return { value: 50, signal: 'neutral' }; const e = calcRSI(prices, len) || 50; const ch = []; for (let i = 1; i < prices.length; i++) ch.push(Math.abs(prices[i] - prices[i - 1])); const fs = ch.slice(-len); const mn = Math.min(...fs), mx = Math.max(...fs); const nf = mx !== mn ? ((ch[ch.length - 1] - mn) / (mx - mn)) * 100 : 50; const v = calcStoch(prices, len) || 50; const atr = calcATR(prices, len); const vol = atr ? (atr / prices[prices.length - 1]) * 100 : 1; const wE = clamp(0.5 + (vol - 2) / 16, 0.3, 0.7); const wF = (1 - wE) / 2; const val = wE * e + wF * nf + wF * v; return { value: clamp(val, 0, 100), signal: val < 35 ? 'bullish' : val > 65 ? 'bearish' : 'neutral' }; }
function calcFractalHarmonic(prices) { if (prices.length < 34) return { value: 50, signal: 'neutral' }; const macd = calcMACD(prices, 5, 20, 9); const rsi = calcRSI(prices, 14) || 50; const cci = calcCCI(prices, 20) || 0; const hi = Math.max(...prices.slice(-20)), lo = Math.min(...prices.slice(-20)); const fd = hi !== lo ? ((prices[prices.length - 1] - lo) / (hi - lo)) * 100 : 50; const mn = macd && macd.signal != null ? clamp((macd.macd - macd.signal) * 100 + 50, 0, 100) : 50; const cn = clamp((cci + 100) / 2, 0, 100); const v = mn * 0.3 + rsi * 0.25 + cn * 0.25 + fd * 0.2; return { value: clamp(v, 0, 100), signal: v < 35 ? 'bullish' : v > 65 ? 'bearish' : 'neutral' }; }
function calcBoilingPoint(prices, vols) { if (prices.length < 50 || !vols || vols.length < 20) return { value: 50, signal: 'neutral' }; const e14 = calcEMA(prices, 14) || prices[prices.length - 1]; const pt = ((prices[prices.length - 1] - e14) / e14) * 100; const vr = calcRSI(vols, 14) || 50; const e50 = calcEMA(prices, 50) || prices[prices.length - 1]; const mt = ((prices[prices.length - 1] - e50) / e50) * 100; const bp = Math.min(100, 15 + (vr / 100) * 25 + Math.min(Math.abs(pt), 100) / 100 * (pt > 0 ? 25 : 10) + Math.min(Math.abs(mt), 100) / 100 * 20); return { value: bp, signal: bp < 35 ? 'bullish' : bp > 65 ? 'bearish' : 'neutral' }; }
function calcConfluence(prices) { if (prices.length < 26) return { value: 50, signal: 'neutral' }; const rsi = calcRSI(prices, 14) || 50; const macd = calcMACD(prices, 12, 26, 9); const mn = macd && macd.signal != null ? clamp((macd.macd - macd.signal) / prices[prices.length - 1] * 1000 + 50, 0, 100) : 50; const st = calcStoch(prices, 14) || 50; const cci = calcCCI(prices, 20) || 0; const dn = clamp((cci + 100) / 2, 0, 100); const v = rsi * 0.2 + mn * 0.2 + st * 0.2 + dn * 0.2 + 50 * 0.2; return { value: clamp(v, 0, 100), signal: v < 30 ? 'bullish' : v > 70 ? 'bearish' : 'neutral' }; }
function calcMomentum(prices) { if (prices.length < 30) return { value: 50, signal: 'neutral' }; const rsi = calcRSI(prices, 14) || 50; const e10 = calcEMA(prices, 10) || prices[prices.length - 1]; const e30 = calcEMA(prices, 30) || prices[prices.length - 1]; const t = e10 > e30 ? 1 : -1; const v = 50 + t * (rsi - 50) * 0.5; return { value: clamp(v, 0, 100), signal: v < 35 ? 'bearish' : v > 65 ? 'bullish' : 'neutral' }; }
function calcUVOV(prices) { const sma = calcSMA(prices, 20); if (!sma) return { value: 50, signal: 'neutral', raw: 0 }; const uv = 100 * (prices[prices.length - 1] - sma) / sma; return { value: clamp(uv + 100, 0, 100), signal: uv > 50 ? 'bearish' : uv < -50 ? 'bullish' : 'neutral', raw: uv }; }
function calcPiCycle(prices) { if (prices.length < 350) return { value: 50, signal: 'neutral', ratio: 0, above: false, distFromMultiplier: 0 }; const s111 = calcSMA(prices, 111); const s350 = calcSMA(prices, 350); if (!s111 || !s350) return { value: 50, signal: 'neutral', ratio: 0, above: false, distFromMultiplier: 0 }; const ml = s350 * 2; const r = s111 / ml; let sig = 'neutral'; if (s111 >= ml) sig = 'bearish'; else if (s111 < s350) sig = 'bullish'; const d = ml > 0 ? ((s111 - ml) / ml) * 100 : 0; return { value: clamp(r * 50, 0, 100), signal: sig, ratio: r, above: s111 >= ml, distFromMultiplier: d }; }
function calcDivergence(prices) { if (prices.length < 50) return { bullish: false, bearish: false }; const r1 = calcRSI(prices, 14) || 50; const r2 = calcRSI(prices.slice(0, prices.length - 30), 14) || 50; const p1 = prices[prices.length - 1]; const p2 = prices[prices.length - 31]; return { bullish: p1 < p2 && r1 > r2, bearish: p1 > p2 && r1 < r2 }; }

const HALVINGS = [new Date('2012-11-28'), new Date('2016-07-09'), new Date('2020-05-11'), new Date('2024-04-20')];

function fakeFearGreed(prices) { const rsi = calcRSI(prices, 14) || 50; const fg = clamp(rsi + (rsi - 50) * 0.5, 0, 100); let s = 'neutral'; if (fg < 30) s = 'bullish'; else if (fg > 70) s = 'bearish'; else if (fg < 40) s = 'bullish'; else if (fg > 60) s = 'bearish'; return { value: round(fg), signal: s }; }

function calcRec(ind, w) {
  let ts = 0, mp = 0;
  const add = (s, wt, st = 1) => { st = clamp(st, 0, 1); mp += wt; if (s === 'bullish') ts += wt * st; else if (s === 'bearish') ts -= wt * st; };
  const addG = (members, gw) => { mp += gw; const act = members.filter(m => m.signal !== 'neutral' && m.strength > 0); if (!act.length) return; const b = act.filter(m => m.signal === 'bullish').length; const r = act.filter(m => m.signal === 'bearish').length; const avg = act.reduce((s, m) => s + m.strength, 0) / act.length; if (b > r) ts += gw * avg; else if (r > b) ts -= gw * avg; };
  const sfv = (v, m = 50) => clamp(Math.abs(v - m) / m, 0, 1);
  addG([{ name: 'EFV', signal: ind.efv.signal, strength: sfv(ind.efv.value) }, { name: 'H', signal: ind.harmonic.signal, strength: sfv(ind.harmonic.value) }, { name: 'C', signal: ind.confluence.signal, strength: sfv(ind.confluence.value) }], w.taGroup || 24);
  add(ind.boiling.signal, w.boiling, sfv(ind.boiling.value));
  add(ind.momentum.signal, w.momentum, sfv(ind.momentum.value));
  const uv = clamp(Math.abs(ind.uvov.raw) / 100, 0, 1);
  if (ind.uvov.raw < -50) add('bullish', w.uvov, uv); else if (ind.uvov.raw > 50) add('bearish', w.uvov, uv); else add('neutral', w.uvov);
  add(ind.halving.signal, w.halving, 0.8);
  add(ind.fearGreed.signal, w.fearGreed, sfv(ind.fearGreed.value));
  const rs = sfv(ind.rsi);
  if (ind.rsi < 35) add('bullish', w.rsi, rs); else if (ind.rsi > 65) add('bearish', w.rsi, rs); else add('neutral', w.rsi);
  if (ind.piCycle.above) { const s = clamp(Math.abs(ind.piCycle.distFromMultiplier) / 10, 0.5, 1); ts -= 30 * s; mp += 30; } else if (ind.piCycle.ratio < 0.7) { ts += 20; mp += 20; } else add(ind.piCycle.signal, 10, sfv(ind.piCycle.value));
  if (ind.divergence.bullish) { ts += 20; mp += 20; } else if (ind.divergence.bearish) { ts -= 20; mp += 20; }
  const n = ((ts + mp) / (mp * 2)) * 100;
  return { action: n >= 58 ? 'BUY' : n > 42 ? 'HOLD' : 'SELL', score: round(n) };
}

async function main() {
  console.log('Downloading historical data...');
  const b1 = await fetchJSON('https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=1000&startTime=' + (Date.now() - 2000 * 86400000));
  const b2 = await fetchJSON('https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=1000&startTime=' + (b1[b1.length-1][0] + 86400000));
  const seen = new Set();
  const candles = [...b1, ...b2].filter(c => !seen.has(c[0]) && seen.add(c[0])).sort((a, b) => a[0] - b[0]).map(c => ({ t: c[0], c: parseFloat(c[4]), v: parseFloat(c[5]) }));
  const prices = candles.map(c => c.c);
  const vols = candles.map(c => c.v);
  const WARMUP = 400;

  // Precompute all indicators for each day
  console.log('Precomputing indicators...');
  const precomputed = [];
  for (let i = WARMUP; i < candles.length; i++) {
    const slice = prices.slice(0, i + 1);
    const volSlice = vols.slice(0, i + 1);
    const date = new Date(candles[i].t);
    let hRef = HALVINGS[HALVINGS.length - 1];
    for (let h = HALVINGS.length - 1; h >= 0; h--) { if (date >= HALVINGS[h]) { hRef = HALVINGS[h]; break; } }
    const ws = Math.floor((date - hRef) / 604800000);
    let hs = 'neutral'; if (ws < 45) hs = 'bullish'; else if (ws < 85) hs = 'neutral'; else if (ws < 140) hs = 'bearish'; else hs = 'bullish';
    const ind = {
      efv: calcAdaptiveEFV(slice), harmonic: calcFractalHarmonic(slice),
      boiling: calcBoilingPoint(slice, volSlice), confluence: calcConfluence(slice),
      momentum: calcMomentum(slice), uvov: calcUVOV(slice),
      halving: { signal: hs }, fearGreed: fakeFearGreed(slice),
      piCycle: calcPiCycle(slice), divergence: calcDivergence(slice),
      rsi: calcRSI(slice, 14) || 50,
    };
    const futureIdx = Math.min(i + 7, candles.length - 1);
    const ret = ((candles[futureIdx].c - candles[i].c) / candles[i].c) * 100;
    precomputed.push({ ind, ret, score: 0, action: '' });
  }
  console.log(`Precomputed ${precomputed.length} days\n`);

  // Grid search: vary key weights
  const baseW = { taGroup: 24, boiling: 16, momentum: 10, uvov: 12, halving: 18, fearGreed: 8, rsi: 6, onchainCycle: 20, difficulty: 6, txCount: 8, twitter: 4 };
  const variations = [];
  
  // Vary taGroup, boiling, momentum, uvov, halving, fearGreed, rsi
  const params = [
    { key: 'taGroup', values: [16, 20, 24, 28, 32] },
    { key: 'boiling', values: [10, 14, 18, 22] },
    { key: 'momentum', values: [6, 10, 14, 18] },
    { key: 'uvov', values: [6, 10, 14, 18] },
    { key: 'halving', values: [10, 14, 18, 22] },
    { key: 'fearGreed', values: [4, 8, 12, 16] },
    { key: 'rsi', values: [4, 6, 10, 14] },
  ];

  // Random sampling: pick random values for each param, test 500 combinations
  const N_TRIALS = 500;
  let best = { accuracy: 0, weights: null };
  let bestAlpha = { alpha: -999, weights: null };
  
  for (let trial = 0; trial < N_TRIALS; trial++) {
    const w = { ...baseW };
    for (const p of params) {
      w[p.key] = p.values[Math.floor(Math.random() * p.values.length)];
    }
    
    // Run signal on all precomputed days
    let correct = 0, total = 0, pnl = 0, trades = 0;
    for (const d of precomputed) {
      const rec = calcRec(d.ind, w);
      d.score = rec.score;
      d.action = rec.action;
      
      if (d.action === 'BUY' || d.action === 'SELL') {
        total++;
        if ((d.action === 'BUY' && d.ret > 0) || (d.action === 'SELL' && d.ret < 0)) correct++;
        if (d.action === 'BUY') { pnl += d.ret; trades++; if (d.ret > 0) trades; }
        else { pnl -= d.ret; trades++; }
      }
    }
    
    const accuracy = total > 0 ? correct / total : 0;
    const alpha = pnl; // total P&L
    
    if (accuracy > best.accuracy) {
      best = { accuracy, weights: { ...w }, correct, total };
    }
    if (alpha > bestAlpha.alpha) {
      bestAlpha = { alpha, weights: { ...w }, pnl, trades };
    }
    
    if ((trial + 1) % 100 === 0) console.log(`  Trial ${trial + 1}/${N_TRIALS}...`);
  }

  console.log('\n=== Optimization Results ===\n');
  console.log('Best Accuracy:');
  console.log(`  ${(best.accuracy * 100).toFixed(1)}% (${best.correct}/${best.total} correct)`);
  console.log(`  Weights:`, best.weights);
  console.log();
  console.log('Best Alpha (P&L):');
  console.log(`  +${bestAlpha.alpha.toFixed(2)}% over ${bestAlpha.trades} trades`);
  console.log(`  Weights:`, bestAlpha.weights);

  // Test best accuracy weights with full breakdown
  console.log('\n=== Validation with Best Accuracy Weights ===');
  const w = best.weights;
  let b = 0, h = 0, s = 0, bCorrect = 0, sCorrect = 0, bTotal = 0, sTotal = 0;
  for (const d of precomputed) {
    const rec = calcRec(d.ind, w);
    if (rec.action === 'BUY') { b++; bTotal++; if (d.ret > 0) bCorrect++; }
    else if (rec.action === 'SELL') { s++; sTotal++; if (d.ret < 0) sCorrect++; }
    else h++;
  }
  console.log(`  BUY:  ${b} days | ${(bTotal > 0 ? bCorrect / bTotal * 100 : 0).toFixed(1)}% correct`);
  console.log(`  HOLD: ${h} days`);
  console.log(`  SELL: ${s} days | ${(sTotal > 0 ? sCorrect / sTotal * 100 : 0).toFixed(1)}% correct`);
}

main().catch(e => { console.error(e); process.exit(1); });
