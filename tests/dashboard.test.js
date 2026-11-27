const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const s = require('../script.js');
const fredHandler = require('../api/fred.js');
const onchainHandler = require('../api/onchain.js');

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    ended: false,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
    end() { this.ended = true; return this; },
  };
}

test('DOM integrity: every $() ID in script.js exists in index.html', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
  const htmlIds = new Set([...html.matchAll(/id=["']([^"']+)["']/g)].map(m => m[1]));
  const jsIds = new Set([...js.matchAll(/\$\(["']([^"']+)["']\)/g)].map(m => m[1]));
  const missing = [...jsIds].filter(id => !htmlIds.has(id));
  assert.deepEqual(missing, []);
});

test('lerpScore interpolates, clamps, and guards invalid input', () => {
  assert.equal(s.lerpScore(null, [[0, 0], [10, 100]]), null);
  assert.equal(s.lerpScore(NaN, [[0, 0], [10, 100]]), null);
  assert.equal(s.lerpScore(-5, [[0, 10], [10, 90]]), 10);
  assert.equal(s.lerpScore(5, [[0, 10], [10, 90]]), 50);
  assert.equal(s.lerpScore(20, [[0, 10], [10, 90]]), 90);
});

test('escapeHtml neutralizes XSS payloads', () => {
  assert.equal(
    s.escapeHtml(`<img src=x onerror="alert('xss')">&`),
    '&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;&amp;',
  );
});

test('calendar-date FRED lookbacks handle weekend gaps accurately', () => {
  // Simulate ~21 trading days/month: 30 calendar days ago is ~21 rows back, not 29
  const series = [];
  const start = Date.UTC(2026, 10, 24);
  for (let d = 0; d < 120; d++) {
    const dt = new Date(start - d * 86400000);
    const dow = dt.getUTCDay();
    if (dow === 0 || dow === 6) continue; // skip weekends
    series.push({
      date: dt.toISOString().slice(0, 10),
      value: d === 0 ? 2.8 : d >= 30 && d < 35 ? 2.5 : d >= 90 ? 2.1 : 2.6,
    });
  }
  const ry = s.calcRealYieldSignal(series);
  assert.ok(ry);
  assert.ok(Math.abs(ry.change30d - 0.3) < 1e-6);
  assert.ok(Math.abs(ry.change90d - 0.7) < 1e-6);
  assert.equal(ry.signal, 'bearish');
});

test('Cycle price models compute valid risk scores and handle short arrays', () => {
  assert.equal(s.calc200WMA([], 60000).hasData, false);
  const weekly = Array.from({ length: 220 }, (_, i) => ({ t: i, h: 70000, l: 40000, c: 50000 }));
  const wma = s.calc200WMA(weekly, 50000);
  assert.equal(wma.hasData, true);
  assert.equal(wma.multiple, 1);
  assert.equal(wma.risk, 10);

  const daily = Array.from({ length: 750 }, () => 50000);
  assert.equal(s.calcPiCycle(daily).hasData, true);
  assert.equal(s.calc2YMultiplier(daily, 50000).hasData, true);
  assert.equal(s.calcMayerMultiple(daily, 50000).mayer, 1);
  assert.equal(s.calcPowerLaw(60000).hasData, true);
  assert.equal(s.calcATHDrawdown(weekly, 35000).drawdownPct, -50);
});

test('Halving cycle handles current date and rolls over past week 208', () => {
  const wk135 = s.calcHalvingCycle(new Date('2026-11-27T00:00:00Z'));
  assert.equal(wk135.weeksSince, 135);
  assert.equal(wk135.zone, 'Bear / Distribution');

  const future = s.calcHalvingCycle(new Date('2028-06-01T00:00:00Z'));
  assert.ok(future.weeksSince >= 0 && future.weeksSince < s.HALVING_ZONES.CYCLE_TOTAL_WEEKS);
});

test('Hash Ribbons & Difficulty handle realistic series and short series', () => {
  assert.equal(s.calcHashRibbons([]).hasData, false);
  const hr = Array.from({ length: 120 }, (_, i) => ({ ts: i, v: i < 90 ? 1e21 : 0.8e21 }));
  const res = s.calcHashRibbons(hr);
  assert.equal(res.hasData, true);
  assert.equal(res.isCapitulating, true);
  assert.ok(res.capitulationZones.length >= 1);
  // Normalized over valid SMA60 window (indices 60..119)
  assert.ok(res.capitulationZones[0].pctStart >= 0 && res.capitulationZones[0].pctStart <= 100);
  assert.equal(res.capitulationZones[0].pctEnd, 100);

  const diff = s.calcDifficultyFromSeries([{ adjustment: 2.5 }]);
  assert.equal(diff.hasData, true);
  assert.equal(diff.signal, 'bullish');
});

test('calcCycleRisk & getCycleVerdictMeta cover all zones and zero-weight edge case', () => {
  assert.equal(s.getCycleVerdictMeta(15).action, 'STRONG BUY');
  assert.equal(s.getCycleVerdictMeta(30).action, 'ACCUMULATE');
  assert.equal(s.getCycleVerdictMeta(50).action, 'HOLD');
  assert.equal(s.getCycleVerdictMeta(70).action, 'SCALE OUT');
  assert.equal(s.getCycleVerdictMeta(90).action, 'STRONG SELL');

  const zeroWeights = s.calcCycleRisk({}, { onchain: 0, cycleModels: 0, halvingMining: 0, macro: 0 });
  assert.equal(zeroWeights.cycleRisk, 50);
});

test('shouldSaveHistory throttles frequent polling and saves meaningful changes', () => {
  const t0 = 1_700_000_000_000;
  const base = { time: t0, risk: 27, action: 'ACCUMULATE' };
  assert.equal(s.shouldSaveHistory(undefined, base, false), true);
  assert.equal(s.shouldSaveHistory(base, { time: t0 + 60_000, risk: 27, action: 'ACCUMULATE' }, false), false);
  assert.equal(s.shouldSaveHistory(base, { time: t0 + 60_000, risk: 29, action: 'ACCUMULATE' }, false), true);
  assert.equal(s.shouldSaveHistory(base, { time: t0 + 60_000, risk: 27, action: 'HOLD' }, false), true);
  assert.equal(s.shouldSaveHistory(base, { time: t0 + s.HISTORY_MIN_INTERVAL_MS, risk: 27, action: 'ACCUMULATE' }, false), true);
  assert.equal(s.shouldSaveHistory(base, { time: t0 + 10_000, risk: 27, action: 'ACCUMULATE' }, true), true);
});

test('computeFeedHealth accurately counts live, fallback, and failed feeds', () => {
  const h = s.computeFeedHealth([
    { name: 'Price', ok: true, fallback: true },
    { name: 'On-Chain', ok: true, fallback: false },
    { name: 'FRED M2', ok: false },
  ]);
  assert.equal(h.total, 3);
  assert.equal(h.live, 1);
  assert.deepEqual(h.fallbacks, ['Price']);
  assert.deepEqual(h.failed, ['FRED M2']);
  assert.equal(h.allHealthy, false);
});

test('api/fred handler validates CORS origin, HEAD, method, series, Cache-Control, and missing FRED_API_KEY', async () => {
  assert.equal(fredHandler.isAllowedOrigin('https://btc-cycle-engine.vercel.app'), true);
  assert.equal(fredHandler.isAllowedOrigin('http://localhost:3000'), true);
  assert.equal(fredHandler.isAllowedOrigin('https://evil.example.com'), false);

  const optRes = mockRes();
  await fredHandler({ method: 'OPTIONS', headers: { origin: 'https://btc-cycle-engine.vercel.app' } }, optRes);
  assert.equal(optRes.statusCode, 200);
  assert.equal(optRes.ended, true);
  assert.equal(optRes.headers['Access-Control-Allow-Origin'], 'https://btc-cycle-engine.vercel.app');
  assert.equal(optRes.headers['Cache-Control'], 'no-store');

  const evilRes = mockRes();
  await fredHandler({ method: 'POST', headers: { origin: 'https://evil.example.com' }, query: { series: 'M2SL' } }, evilRes);
  assert.equal(evilRes.statusCode, 405);
  assert.equal(evilRes.headers['Access-Control-Allow-Origin'], undefined);
  assert.equal(evilRes.headers['Cache-Control'], 'no-store');

  const badRes = mockRes();
  await fredHandler({ method: 'GET', query: { series: 'BAD' } }, badRes);
  assert.equal(badRes.statusCode, 400);
  assert.equal(badRes.headers['Cache-Control'], 'no-store');

  const prevKey = process.env.FRED_API_KEY;
  delete process.env.FRED_API_KEY;
  try {
    const noKeyRes = mockRes();
    await fredHandler({ method: 'GET', query: { series: 'M2SL' } }, noKeyRes);
    assert.equal(noKeyRes.statusCode, 503);
    assert.equal(noKeyRes.headers['Cache-Control'], 'no-store');

    process.env.FRED_API_KEY = 'test-key';
    const headRes = mockRes();
    await fredHandler({ method: 'HEAD', query: { series: 'M2SL' } }, headRes);
    assert.equal(headRes.statusCode, 200);
    assert.equal(headRes.ended, true);
    assert.match(headRes.headers['Cache-Control'], /s-maxage=3600/);
  } finally {
    if (prevKey !== undefined) process.env.FRED_API_KEY = prevKey;
    else delete process.env.FRED_API_KEY;
  }
});

test('api/onchain supports HEAD, rejects POST with no-store, and computes true Delta Cap', async () => {
  const headRes = mockRes();
  await onchainHandler({ method: 'HEAD' }, headRes);
  assert.equal(headRes.statusCode, 200);
  assert.equal(headRes.ended, true);

  const methodRes = mockRes();
  await onchainHandler({ method: 'POST' }, methodRes);
  assert.equal(methodRes.statusCode, 405);
  assert.equal(methodRes.headers['Cache-Control'], 'no-store');

  const rows = [];
  for (let i = 0; i < 400; i++) {
    const date = new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
    // Average Cap = mean(100..499) ~ 300B; latest Market Cap = 400B; MVRV = 2.0 => Realized Cap = 200B
    const mc = i < 399 ? 200e9 : 400e9;
    rows.push({
      time: `${date}T00:00:00.000000000Z`,
      CapMrktCurUSD: String(mc),
      CapMVRVCur: i < 399 ? '1.5' : '2.0',
      SplyCur: '20000000',
      PriceUSD: String(mc / 20000000),
      IssTotUSD: '30000000',
      TxTfrCnt: '500000',
    });
  }
  const out = onchainHandler.computeOnChainMetrics(rows);
  assert.equal(out.success, true);
  // Realized Cap = 400B / 2.0 = 200B; Average Cap ~ 200.5B => Delta Cap = 0 (clamped at >= 0)
  // Now test with higher Realized Cap than Average Cap:
  rows[rows.length - 1].CapMrktCurUSD = '800000000000'; // 800B
  rows[rows.length - 1].CapMVRVCur = '2.0'; // Realized Cap = 400B, Average Cap ~ 201.5B => Delta Cap ~ 198.5B
  const out2 = onchainHandler.computeOnChainMetrics(rows);
  assert.ok(out2.metrics.deltaCap.value > 190e9 && out2.metrics.deltaCap.value < 205e9);
  assert.ok(out2.metrics.deltaCap.deltaPrice > 9500 && out2.metrics.deltaCap.deltaPrice < 10300);
  assert.ok(out2.metrics.deltaCap.ratio > 3.9 && out2.metrics.deltaCap.ratio < 4.2);
});
