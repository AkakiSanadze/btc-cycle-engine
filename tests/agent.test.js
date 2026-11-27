const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../lib/engine.js');
const stateHandler = require('../api/state.js');
const cli = require('../bin/btc-cycle.js');

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    text: null,
    ended: false,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
    send(data) { this.text = data; return this; },
    end(data) { this.ended = true; if (data !== undefined) this.text = data; return this; },
  };
}

function sampleRawFeeds() {
  const dailyCandles = Array.from({ length: 800 }, (_, i) => ({
    t: Date.UTC(2024, 0, 1) + i * 86400000,
    h: 65000,
    l: 55000,
    c: 60000,
    v: 1000,
  }));
  const weeklyCandles = Array.from({ length: 220 }, (_, i) => ({
    t: Date.UTC(2022, 0, 1) + i * 7 * 86400000,
    h: 100000,
    l: 40000,
    c: 50000,
    v: 5000,
  }));
  return {
    priceData: { price: 60000, change24h: 2.5, source: 'CoinPaprika' },
    globalData: { data: { total_market_cap: { usd: 2.5e12 }, market_cap_percentage: { btc: 58.2 }, total_volume: { usd: 80e9 } } },
    usdtData: { marketCap: 150e9, price: 1 },
    fearGreedRaw: { data: [{ value: '35', value_classification: 'Fear' }, { value: '42', value_classification: 'Fear' }] },
    hashNum: 750e9,
    mempoolRaw: { count: 12345 },
    futuresData: {
      fundingRate: 0.0001, frSignal: 'neutral',
      lsRatio: 1.1, lsSignal: 'neutral',
      takerRatio: 1.05, takerSignal: 'neutral',
      openInterest: 85000,
    },
    dailyCandles,
    weeklyCandles,
    onchainData: {
      success: true,
      metrics: {
        mvrv: { value: 1.8, signal: 'neutral', realizedCap: 650e9, realizedPrice: 33000 },
        nupl: { value: 0.44, signal: 'neutral', label: 'Belief', realizedPrice: 33000 },
        mvrvZScore: { value: 1.5, signal: 'neutral', mvrv: 1.8 },
        puellMultiple: { value: 0.9, signal: 'neutral', todayIssuance: 28e6, avgIssuance: 31e6 },
        deltaCap: { value: 400e9, deltaPrice: 20000, ratio: 3.0, signal: 'neutral' },
        txCount: { value: 450000, avg30d: 420000, signal: 'neutral' },
      },
    },
    hr3mFull: {
      hashrates: Array.from({ length: 120 }, (_, i) => ({ ts: i, v: 7.5e20 })),
      difficulty: [{ adjustment: 1.5 }],
    },
    m2Raw: null,
    fedRaw: null,
    realYieldRaw: null,
    dxyVal: 101.5,
    chainStats: { totalFeesBtc: 12.4, nTx: 440000 },
  };
}

test('engine.parseWeights handles defaults, CSV, aliases, and clamping', () => {
  assert.deepEqual(engine.parseWeights(), { onchain: 35, cycleModels: 30, halvingMining: 20, macro: 15 });
  assert.deepEqual(engine.parseWeights('40,25,20,15'), { onchain: 40, cycleModels: 25, halvingMining: 20, macro: 15 });
  assert.deepEqual(engine.parseWeights({ onchain: 99, models: -5, halving: 10, macro: 'abc' }), {
    onchain: 50,
    cycleModels: 0,
    halvingMining: 10,
    macro: 15,
  });
});

test('engine.assembleSnapshot, buildSummary, pickSection, and formatMarkdown produce valid structured output', () => {
  const snap = engine.assembleSnapshot(sampleRawFeeds(), {
    now: new Date('2026-11-27T12:00:00Z'),
    weights: { onchain: 35, cycleModels: 30, halvingMining: 20, macro: 15 },
  });

  assert.equal(snap.schemaVersion, '1.0');
  assert.equal(snap.price.usd, 60000);
  assert.ok(snap.verdict.cycleRisk >= 0 && snap.verdict.cycleRisk <= 100);
  assert.equal(snap.verdict.categories.length, 4);
  assert.equal(snap.indicators.onchain.mvrvZScore.source, 'CoinMetrics');
  assert.equal(snap.indicators.halvingMining.halving.weeksSince, 135);
  assert.equal(snap.feedHealth.total, 16);
  assert.deepEqual(snap.feedHealth.failed, ['FRED M2', 'FRED WALCL', 'FRED DFII10']);

  const summary = engine.buildSummary(snap);
  assert.equal(summary.verdict.cycleRisk, snap.verdict.cycleRisk);
  assert.equal(summary.keyMetrics.mvrvZScore, 1.5);
  assert.equal(summary.keyMetrics.halvingWeek, 135);

  const ocSlice = engine.pickSection(snap, 'onchain');
  assert.equal(ocSlice.section, 'onchain');
  assert.equal(ocSlice.onchain.deltaCap.deltaPriceUsd, 20000);
  assert.equal(engine.pickSection(snap, 'invalid'), null);

  const mdFull = engine.formatMarkdown(snap);
  assert.match(mdFull, /# BTC 4-Year Cycle Engine Snapshot/);
  assert.match(mdFull, /## On-Chain Valuation/);
  assert.match(mdFull, /## Tactical Timing/);

  const mdSummary = engine.formatMarkdown(snap, { summary: true });
  assert.match(mdSummary, /## Category Breakdown/);
  assert.ok(!mdSummary.includes('## On-Chain Valuation'));
});

test('api/state handler validates methods, query params, formats, weights, and caching', async () => {
  const optRes = mockRes();
  await stateHandler({ method: 'OPTIONS' }, optRes);
  assert.equal(optRes.statusCode, 200);
  assert.equal(optRes.headers['Cache-Control'], 'no-store');

  const postRes = mockRes();
  await stateHandler({ method: 'POST' }, postRes);
  assert.equal(postRes.statusCode, 405);
  assert.equal(postRes.headers['Cache-Control'], 'no-store');

  const badView = mockRes();
  await stateHandler({ method: 'GET', query: { view: 'weird' } }, badView);
  assert.equal(badView.statusCode, 400);

  const badSection = mockRes();
  await stateHandler({ method: 'GET', query: { section: 'nope' } }, badSection);
  assert.equal(badSection.statusCode, 400);

  const headRes = mockRes();
  await stateHandler({ method: 'HEAD', query: {} }, headRes);
  assert.equal(headRes.statusCode, 200);
  assert.match(headRes.headers['Cache-Control'], /s-maxage=60/);

  const prevCompute = stateHandler._computeSnapshot;
  let capturedWeights = null;
  stateHandler._computeSnapshot = async ({ weights }) => {
    capturedWeights = weights;
    return engine.assembleSnapshot(sampleRawFeeds(), {
      now: new Date('2026-11-27T12:00:00Z'),
      weights,
    });
  };

  try {
    const sumRes = mockRes();
    await stateHandler({ method: 'GET', query: { view: 'summary', weights: '40,30,15,15' } }, sumRes);
    assert.equal(sumRes.statusCode, 200);
    assert.deepEqual(capturedWeights, { onchain: 40, cycleModels: 30, halvingMining: 15, macro: 15 });
    assert.ok(sumRes.body.keyMetrics);
    assert.match(sumRes.headers['Cache-Control'], /s-maxage=60/);

    const mdRes = mockRes();
    await stateHandler({ method: 'GET', query: { format: 'markdown', view: 'summary', fresh: '1' } }, mdRes);
    assert.equal(mdRes.statusCode, 200);
    assert.equal(mdRes.headers['Cache-Control'], 'no-store');
    assert.match(mdRes.headers['Content-Type'], /text\/markdown/);
    assert.match(mdRes.text, /BTC 4-Year Cycle Engine Snapshot/);

    const secRes = mockRes();
    await stateHandler({ method: 'GET', query: { section: 'health' } }, secRes);
    assert.equal(secRes.statusCode, 200);
    assert.equal(secRes.body.section, 'health');
    assert.equal(secRes.body.feedHealth.total, 16);
  } finally {
    stateHandler._computeSnapshot = prevCompute;
  }
});

test('bin/btc-cycle.js parses CLI flags and evaluates threshold exit codes', () => {
  const parsed = cli.parseArgs(['--json', '--summary', '--remote', '--weights', '45,25,15,15', '--max-risk', '60']);
  assert.equal(parsed.json, true);
  assert.equal(parsed.summary, true);
  assert.equal(parsed.remote, true);
  assert.equal(parsed.weights, '45,25,15,15');
  assert.equal(parsed.maxRisk, 60);

  assert.throws(() => cli.parseArgs(['--section', 'bogus']), /Invalid --section/);
  assert.throws(() => cli.parseArgs(['--unknown-flag']), /Unknown flag/);

  const snap = { verdict: { cycleRisk: 72, action: 'SCALE OUT' } };
  assert.equal(cli.evaluateThresholds(snap, { maxRisk: 65, minRisk: null, expectAction: null }), 2);
  assert.equal(cli.evaluateThresholds(snap, { maxRisk: 80, minRisk: null, expectAction: null }), 0);
  assert.equal(cli.evaluateThresholds(snap, { maxRisk: null, minRisk: null, expectAction: 'HOLD' }), 2);
  assert.equal(cli.evaluateThresholds(snap, { maxRisk: null, minRisk: null, expectAction: 'SCALE OUT' }), 0);
});

test('Agent discovery files (AGENTS.md, llms.txt, Hermes SKILL.md) exist and are well-formed', () => {
  const root = path.join(__dirname, '..');
  const agentsMd = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const llmsTxt = fs.readFileSync(path.join(root, 'llms.txt'), 'utf8');
  const skillMd = fs.readFileSync(path.join(root, 'skills', 'btc-cycle-engine', 'SKILL.md'), 'utf8');

  assert.match(agentsMd, /\/api\/state/);
  assert.match(llmsTxt, /https:\/\/btc-cycle-engine\.vercel\.app\/api\/state/);
  assert.match(skillMd, /^---\nname: btc-cycle-engine\ndescription:/);
});
