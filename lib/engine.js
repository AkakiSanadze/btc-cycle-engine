const s = require('../script.js');
const onchainApi = require('../api/onchain.js');

const SCHEMA_VERSION = '1.0';
const FETCH_TIMEOUT_MS = 10000;
const FRED_BASE_URL = 'https://api.stlouisfed.org/fred/series/observations';
const BINANCE_VISION_KLINES = 'https://data-api.binance.vision/api/v3/klines';
const BINANCE_VISION_TICKER = 'https://data-api.binance.vision/api/v3/ticker/24hr?symbol=BTCUSDT';
const OKX_API = {
  FUNDING: 'https://www.okx.com/api/v5/public/funding-rate?instId=BTC-USDT-SWAP',
  OI: 'https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP',
  LS: 'https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=BTC&period=1H',
  TAKER: 'https://www.okx.com/api/v5/rubik/stat/taker-volume?ccy=BTC&instType=CONTRACTS&period=1H',
};

const WEIGHT_KEYS = ['onchain', 'cycleModels', 'halvingMining', 'macro'];
const VALID_SECTIONS = new Set(['verdict', 'onchain', 'models', 'halving', 'macro', 'tactical', 'health']);

function clampWeight(val, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(50, Math.round(n)));
}

/**
 * Parse custom category weights from an object or comma-separated string ("35,30,20,15").
 * Clamps each weight to [0, 50] to match the dashboard UI sliders.
 */
function parseWeights(input) {
  const base = { ...s.DEFAULT_WEIGHTS };
  if (!input) return base;

  if (typeof input === 'string') {
    const parts = input.split(',').map(v => v.trim());
    if (parts.length === 4) {
      WEIGHT_KEYS.forEach((k, idx) => {
        if (parts[idx] !== '') base[k] = clampWeight(parts[idx], base[k]);
      });
    }
    return base;
  }

  if (typeof input === 'object') {
    const aliases = {
      onchain: input.onchain,
      cycleModels: input.cycleModels ?? input.models,
      halvingMining: input.halvingMining ?? input.halving,
      macro: input.macro,
    };
    for (const key of WEIGHT_KEYS) {
      if (aliases[key] !== undefined && aliases[key] !== '') {
        base[key] = clampWeight(aliases[key], base[key]);
      }
    }
  }
  return base;
}

function fetchWithTimeout(fetchImpl, url, timeoutMs = FETCH_TIMEOUT_MS) {
  const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
  return fetchImpl(url, signal ? { signal } : {});
}

async function fetchBTCPrice(fetchImpl) {
  try {
    const r = await fetchWithTimeout(fetchImpl, s.API.PRICE);
    if (r.ok) {
      const d = await r.json();
      const price = d?.quotes?.USD?.price;
      if (price && isFinite(price)) {
        return { price, change24h: d.quotes.USD.percent_change_24h || 0, source: 'CoinPaprika' };
      }
    }
  } catch { /* fall through to Binance ticker failover */ }

  for (const tickerUrl of [s.API.BINANCE_TICKER, BINANCE_VISION_TICKER]) {
    try {
      const r2 = await fetchWithTimeout(fetchImpl, tickerUrl);
      if (!r2.ok) continue;
      const d2 = await r2.json();
      const price = parseFloat(d2.lastPrice);
      const change24h = parseFloat(d2.priceChangePercent) || 0;
      if (isFinite(price) && price > 0) {
        return { price, change24h, source: 'Binance fallback' };
      }
    } catch { /* try next mirror */ }
  }
  throw new Error('Price APIs failed');
}

async function fetchGlobal(fetchImpl) {
  try {
    const r = await fetchWithTimeout(fetchImpl, s.API.GLOBAL);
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

async function fetchUSDTData(fetchImpl) {
  try {
    const r = await fetchWithTimeout(fetchImpl, s.API.USDT);
    if (!r.ok) return null;
    const d = await r.json();
    return { marketCap: d.quotes?.USD?.market_cap || 0, price: d.quotes?.USD?.price || 0 };
  } catch { return null; }
}

async function fetchFearGreed(fetchImpl) {
  try {
    const r = await fetchWithTimeout(fetchImpl, s.API.FEAR_GREED);
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

async function fetchHashRate3D(fetchImpl) {
  try {
    const r = await fetchWithTimeout(fetchImpl, s.API.HASH_RATE_3D);
    if (!r.ok) return 0;
    const d = await r.json();
    return d.currentHashrate ? Math.round(d.currentHashrate / 1e9) : 0;
  } catch { return 0; }
}

async function fetchMempoolSafe(fetchImpl) {
  try {
    const r = await fetchWithTimeout(fetchImpl, s.API.MEMPOOL);
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

async function fetchFuturesOKX(fetchImpl) {
  try {
    const [fundRes, oiRes, lsRes, takerRes] = await Promise.all([
      fetchWithTimeout(fetchImpl, OKX_API.FUNDING),
      fetchWithTimeout(fetchImpl, OKX_API.OI),
      fetchWithTimeout(fetchImpl, OKX_API.LS),
      fetchWithTimeout(fetchImpl, OKX_API.TAKER),
    ]);
    const funding = fundRes.ok ? await fundRes.json() : null;
    const oi = oiRes.ok ? await oiRes.json() : null;
    const ls = lsRes.ok ? await lsRes.json() : null;
    const taker = takerRes.ok ? await takerRes.json() : null;
    const fRow = funding?.data?.[0];
    if (!fRow) return null;

    const fr = parseFloat(fRow.fundingRate) || 0;
    const frSignal = fr > 0.0003 ? 'bearish' : fr < -0.0001 ? 'bullish' : 'neutral';

    const lsRatio = ls?.data?.[0]?.[1] ? parseFloat(ls.data[0][1]) || 1 : 1;
    const lsSignal = lsRatio > 1.8 ? 'bearish' : lsRatio < 0.8 ? 'bullish' : 'neutral';

    const tRow = taker?.data?.[0];
    const sellVol = tRow ? parseFloat(tRow[1]) : 0;
    const buyVol = tRow ? parseFloat(tRow[2]) : 0;
    const takerRatio = sellVol > 0 && buyVol > 0 ? buyVol / sellVol : 1;
    const takerSignal = takerRatio > 1.1 ? 'bullish' : takerRatio < 0.9 ? 'bearish' : 'neutral';

    const openInterest = oi?.data?.[0]?.oiCcy ? parseFloat(oi.data[0].oiCcy) || 0 : 0;
    return {
      fundingRate: fr, frSignal,
      lsRatio, lsSignal,
      takerRatio, takerSignal,
      openInterest,
      source: 'OKX fallback',
    };
  } catch { return null; }
}

async function fetchFuturesData(fetchImpl) {
  try {
    const [fundRes, oiRes, lsRes, takerRes] = await Promise.all([
      fetchWithTimeout(fetchImpl, s.API.FUNDING_RATE),
      fetchWithTimeout(fetchImpl, s.API.OPEN_INTEREST),
      fetchWithTimeout(fetchImpl, s.API.LS_RATIO),
      fetchWithTimeout(fetchImpl, s.API.TAKER_BS),
    ]);
    const funding = fundRes.ok ? await fundRes.json() : null;
    const oi = oiRes.ok ? await oiRes.json() : null;
    const ls = lsRes.ok ? await lsRes.json() : null;
    const taker = takerRes.ok ? await takerRes.json() : null;
    if (funding && funding.lastFundingRate !== undefined) {
      const fr = parseFloat(funding.lastFundingRate) || 0;
      const frSignal = fr > 0.0003 ? 'bearish' : fr < -0.0001 ? 'bullish' : 'neutral';

      const lsRatio = ls?.[0] ? parseFloat(ls[0].longShortRatio) || 1 : 1;
      const lsSignal = lsRatio > 1.8 ? 'bearish' : lsRatio < 0.8 ? 'bullish' : 'neutral';

      const takerRatio = taker?.[0] ? parseFloat(taker[0].buySellRatio) || 1 : 1;
      const takerSignal = takerRatio > 1.1 ? 'bullish' : takerRatio < 0.9 ? 'bearish' : 'neutral';

      const openInterest = oi ? parseFloat(oi.openInterest) || 0 : 0;
      return {
        fundingRate: fr, frSignal,
        lsRatio, lsSignal,
        takerRatio, takerSignal,
        openInterest,
        source: 'Binance',
      };
    }
  } catch { /* fall through to OKX */ }

  return fetchFuturesOKX(fetchImpl);
}

async function fetchKlinesMirror(fetchImpl, queryString) {
  for (const base of [BINANCE_VISION_KLINES, s.API.BINANCE_KLINES]) {
    try {
      const r = await fetchWithTimeout(fetchImpl, `${base}?${queryString}`);
      if (!r.ok) continue;
      const d = await r.json();
      if (Array.isArray(d) && d.length) return d;
    } catch { /* try next mirror */ }
  }
  return [];
}

async function fetchDailyCandles(fetchImpl, minDays = 1500) {
  try {
    const limit = Math.min(minDays, 1000);
    const d = await fetchKlinesMirror(fetchImpl, `symbol=BTCUSDT&interval=1d&limit=${limit}`);
    if (!d.length) return [];
    let candles = d.map(k => ({ t: k[0], h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]), v: parseFloat(k[5]) }));
    if (minDays > 1000 && candles.length === 1000) {
      const endTime = candles[0].t - 1;
      const remaining = Math.min(minDays - 1000, 1000);
      const d2 = await fetchKlinesMirror(fetchImpl, `symbol=BTCUSDT&interval=1d&endTime=${endTime}&limit=${remaining}`);
      if (d2.length) {
        const older = d2.map(k => ({ t: k[0], h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]), v: parseFloat(k[5]) }));
        candles = [...older, ...candles];
      }
    }
    return candles;
  } catch { return []; }
}

async function fetchWeeklyCandles(fetchImpl, limit = 500) {
  try {
    const d = await fetchKlinesMirror(fetchImpl, `symbol=BTCUSDT&interval=1w&limit=${limit}`);
    if (!d.length) return [];
    return d.map(k => ({ t: k[0], h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]), v: parseFloat(k[5]) }));
  } catch { return []; }
}

async function fetchHashRate3MFull(fetchImpl) {
  try {
    const r = await fetchWithTimeout(fetchImpl, s.API.HASH_RATE_3M);
    if (!r.ok) return null;
    const d = await r.json();
    return {
      hashrates: (d.hashrates || []).map(h => ({ ts: h.timestamp * 1000, v: h.avgHashrate })),
      difficulty: d.difficulty || [],
    };
  } catch { return null; }
}

async function fetchChainStats(fetchImpl) {
  try {
    const r = await fetchWithTimeout(fetchImpl, s.API.CHAIN_STATS);
    if (!r.ok) return null;
    const d = await r.json();
    return {
      totalFeesBtc: Math.abs((d.total_fees_btc || 0) / 1e8),
      nTx: d.n_tx || 0,
    };
  } catch { return null; }
}

async function fetchDXY(fetchImpl) {
  try {
    const r = await fetchWithTimeout(fetchImpl, s.API.FOREX);
    if (!r.ok) return null;
    const d = await r.json();
    return s.computeDXYFromRates(d.rates);
  } catch { return null; }
}

async function fetchFredSeriesDirect(fetchImpl, series, apiKey) {
  if (!apiKey) return null;
  try {
    const url = `${FRED_BASE_URL}?series_id=${series}&api_key=${encodeURIComponent(apiKey)}&file_type=json&sort_order=desc&limit=120`;
    const r = await fetchWithTimeout(fetchImpl, url, 8000);
    if (!r.ok) return null;
    const d = await r.json();
    return (d.observations || [])
      .filter(o => o.value !== '.' && !isNaN(parseFloat(o.value)))
      .map(o => ({ date: o.date, value: parseFloat(o.value) }));
  } catch { return null; }
}

function roundNum(v, decimals = 2) {
  if (v == null || !Number.isFinite(v)) return null;
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}

/**
 * Assemble a complete, structured snapshot from raw feed results using the exact
 * same scoring engine as script.js.
 */
function assembleSnapshot(raw, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const weights = parseWeights(options.weights);

  const {
    priceData, globalData, usdtData, fearGreedRaw, hashNum, mempoolRaw,
    futuresData, dailyCandles, weeklyCandles, onchainData, hr3mFull,
    m2Raw, fedRaw, realYieldRaw, dxyVal, chainStats,
  } = raw;

  if (!priceData || !Number.isFinite(priceData.price)) {
    throw new Error('Price feed unavailable');
  }

  const price = priceData.price;
  const change24h = priceData.change24h || 0;
  const dailyPrices = (dailyCandles || []).map(c => c.c);
  const weeklyPrices = (weeklyCandles || []).map(c => c.c);

  const fearGreed = s.calcFearGreed(fearGreedRaw);
  const mempoolCount = mempoolRaw?.count != null ? mempoolRaw.count : null;
  const m2Signal = s.calcM2Signal(m2Raw);
  const fedSignal = s.calcFedBalanceSignal(fedRaw);
  const realYieldSignal = s.calcRealYieldSignal(realYieldRaw);
  const dxySignal = s.calcDXYSignal(dxyVal);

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
      risk: s.scoreMVRVZ(zVal),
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
      risk: s.scoreNUPL(nVal),
      source: 'CoinMetrics',
    };
    const pVal = m.puellMultiple?.value;
    puellMultiple = {
      hasData: pVal != null && pVal > 0,
      value: pVal,
      todayIssuance: m.puellMultiple?.todayIssuance || 0,
      avgIssuance: m.puellMultiple?.avgIssuance || 0,
      signal: m.puellMultiple?.signal || 'neutral',
      risk: s.scorePuell(pVal),
      source: 'CoinMetrics',
    };
    const dcRatio = m.deltaCap?.ratio;
    deltaCap = {
      hasData: m.deltaCap?.value != null && dcRatio != null && isFinite(dcRatio),
      value: m.deltaCap?.value,
      deltaPrice: m.deltaCap?.deltaPrice || 0,
      ratio: dcRatio,
      signal: m.deltaCap?.signal || 'neutral',
      risk: s.scoreDeltaRatio(dcRatio),
      source: 'CoinMetrics',
    };
    txCount = {
      hasData: (m.txCount?.value || 0) > 0,
      value: m.txCount?.value || 0,
      avg30d: m.txCount?.avg30d || 0,
      signal: m.txCount?.signal || 'neutral',
    };
  } else {
    mvrv = s.calcMVRVZProxy(dailyPrices, price);
    nupl = s.calcNUPLProxy(dailyPrices, price);
    puellMultiple = s.calcPuellProxy(dailyCandles || []);
    deltaCap = { hasData: false, risk: null };
    txCount = { hasData: false };
  }

  // Cycle Price Models
  const wma200 = s.calc200WMA(weeklyCandles || [], price);
  const piCycle = s.calcPiCycle(dailyPrices);
  const ma2y = s.calc2YMultiplier(dailyPrices, price);
  const mayer = s.calcMayerMultiple(dailyPrices, price);
  const powerLaw = s.calcPowerLaw(price, now.getTime());
  const athDrawdown = s.calcATHDrawdown(weeklyCandles || [], price);

  // Halving & Mining
  const halving = s.calcHalvingCycle(now);
  const hashRibbons = s.calcHashRibbons(hr3mFull?.hashrates || []);
  const difficultyData = s.calcDifficultyFromSeries(hr3mFull?.difficulty || []);

  // Tactical timing (separate from macro Cycle Risk)
  const rsiDaily = s.calcRSI(dailyPrices, 14);
  const rsiWeekly = s.calcRSI(weeklyPrices, 14);
  const divergence = s.calcDivergence(dailyPrices);
  const usdtDominance = s.calcUSDTDominance(usdtData, globalData);

  const internalState = {
    mvrv, nupl, puellMultiple, deltaCap,
    wma200, piCycle, ma2y, mayer, powerLaw, athDrawdown,
    halving, hashRibbons, difficultyData,
    realYieldSignal, m2Signal, fedSignal, dxySignal,
  };

  const verdict = s.calcCycleRisk(internalState, weights);
  const tactical = s.calcTacticalTiming({ fearGreed, rsiDaily, rsiWeekly, divergence, futuresData, usdtDominance });

  const feedHealth = s.computeFeedHealth([
    { name: 'Price', ok: true, fallback: priceData.source !== 'CoinPaprika' },
    { name: 'Global Cap', ok: Boolean(globalData) },
    { name: 'USDT Cap', ok: Boolean(usdtData) },
    { name: 'Fear & Greed', ok: Boolean(fearGreed) },
    { name: 'Hashrate 3D', ok: (hashNum || 0) > 0 },
    { name: 'Mempool', ok: mempoolCount != null },
    { name: 'Binance Futures', ok: Boolean(futuresData), fallback: Boolean(futuresData && futuresData.source && futuresData.source !== 'Binance') },
    { name: 'Daily Candles', ok: (dailyCandles || []).length > 0 },
    { name: 'Weekly Candles', ok: (weeklyCandles || []).length > 0 },
    { name: 'On-Chain', ok: Boolean(onchainData?.success), fallback: !onchainData?.success && dailyPrices.length >= 365 },
    { name: 'Hash Ribbons', ok: Boolean(hr3mFull?.hashrates?.length) },
    { name: 'FRED M2', ok: Boolean(m2Signal) },
    { name: 'FRED WALCL', ok: Boolean(fedSignal) },
    { name: 'FRED DFII10', ok: Boolean(realYieldSignal) },
    { name: 'Forex DXY', ok: Boolean(dxySignal) },
    { name: 'Chain Stats', ok: Boolean(chainStats) },
  ]);

  const realizedPrice = nupl?.realizedPrice ?? null;
  const realizedPremiumPct = realizedPrice ? ((price - realizedPrice) / realizedPrice) * 100 : null;

  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: now.toISOString(),
    price: {
      usd: roundNum(price, 2),
      change24hPct: roundNum(change24h, 2),
      source: priceData.source,
    },
    verdict: {
      cycleRisk: verdict.cycleRisk,
      action: verdict.action,
      zoneClass: verdict.zoneClass,
      subtitle: verdict.subtitle,
      weights,
      zones: [
        { range: '0-20', action: 'STRONG BUY', meaning: 'Generational Accumulation Zone' },
        { range: '20-40', action: 'ACCUMULATE', meaning: 'DCA Value Zone' },
        { range: '40-65', action: 'HOLD', meaning: 'Mid-Cycle · Stay Positioned' },
        { range: '65-80', action: 'SCALE OUT', meaning: 'Take Profit Gradually' },
        { range: '80-100', action: 'STRONG SELL', meaning: 'Cycle Top Danger Zone' },
      ],
      categories: verdict.categories.map(c => ({
        key: c.key,
        label: c.label,
        weight: c.weight,
        sharePct: roundNum(c.sharePct, 1),
        score: roundNum(c.score, 1),
        activeCount: c.activeCount,
        items: c.items.map(i => ({ name: i.name, risk: roundNum(i.risk, 1) })),
      })),
    },
    tactical: {
      score: tactical.score,
      label: tactical.label,
      note: 'Short-term entry timing only; separate from 4-Year Cycle Risk',
    },
    indicators: {
      onchain: {
        mvrvZScore: mvrv?.hasData ? {
          value: roundNum(mvrv.value, 2),
          mvrvRatio: roundNum(mvrv.mvrv, 2),
          signal: mvrv.signal,
          risk: roundNum(mvrv.risk, 1),
          source: mvrv.source,
        } : null,
        nupl: nupl?.hasData ? {
          ratio: roundNum(nupl.ratio, 4),
          pct: roundNum(nupl.valuePct, 1),
          phase: nupl.label,
          signal: nupl.signal,
          risk: roundNum(nupl.risk, 1),
          source: nupl.source,
        } : null,
        puellMultiple: puellMultiple?.hasData ? {
          value: roundNum(puellMultiple.value, 2),
          todayIssuanceUsd: roundNum(puellMultiple.todayIssuance, 0),
          avgIssuanceUsd: roundNum(puellMultiple.avgIssuance, 0),
          signal: puellMultiple.signal,
          risk: roundNum(puellMultiple.risk, 1),
          source: puellMultiple.source,
        } : null,
        deltaCap: deltaCap?.hasData ? {
          capUsd: roundNum(deltaCap.value, 0),
          deltaPriceUsd: roundNum(deltaCap.deltaPrice, 2),
          priceToDeltaRatio: roundNum(deltaCap.ratio, 2),
          signal: deltaCap.signal,
          risk: roundNum(deltaCap.risk, 1),
          source: deltaCap.source,
        } : null,
        realizedPrice: realizedPrice ? {
          usd: roundNum(realizedPrice, 2),
          premiumPct: roundNum(realizedPremiumPct, 1),
        } : null,
        txCount: txCount?.hasData ? {
          latest: Math.round(txCount.value),
          avg30d: Math.round(txCount.avg30d),
          signal: txCount.signal,
        } : null,
        chainStats: chainStats ? {
          totalFeesBtc24h: roundNum(chainStats.totalFeesBtc, 2),
          nTx24h: chainStats.nTx,
        } : null,
      },
      cycleModels: {
        wma200: wma200?.hasData ? {
          sma200wUsd: roundNum(wma200.sma200w, 2),
          multiple: roundNum(wma200.multiple, 2),
          weeksUsed: wma200.weeksUsed,
          risk: roundNum(wma200.risk, 1),
        } : null,
        piCycle: piCycle?.hasData ? {
          sma111Usd: roundNum(piCycle.sma111, 2),
          topLineUsd: roundNum(piCycle.multiplierLine, 2),
          ratio: roundNum(piCycle.ratio, 3),
          distPct: roundNum(piCycle.distPct, 1),
          crossedAbove: piCycle.above,
          risk: roundNum(piCycle.risk, 1),
        } : null,
        ma2yMultiplier: ma2y?.hasData ? {
          buyLineUsd: roundNum(ma2y.sma730, 2),
          sellLineUsd: roundNum(ma2y.topLine, 2),
          multiple: roundNum(ma2y.multiple, 2),
          risk: roundNum(ma2y.risk, 1),
        } : null,
        mayerMultiple: mayer?.hasData ? {
          sma200dUsd: roundNum(mayer.sma200d, 2),
          multiple: roundNum(mayer.mayer, 2),
          risk: roundNum(mayer.risk, 1),
        } : null,
        powerLaw: powerLaw?.hasData ? {
          fairValueUsd: roundNum(powerLaw.fairValue, 2),
          supportUsd: roundNum(powerLaw.support, 2),
          resistanceUsd: roundNum(powerLaw.resistance, 2),
          ratioToFair: roundNum(powerLaw.ratio, 2),
          risk: roundNum(powerLaw.risk, 1),
        } : null,
        athDrawdown: athDrawdown?.hasData ? {
          athUsd: roundNum(athDrawdown.ath, 2),
          drawdownPct: roundNum(athDrawdown.drawdownPct, 1),
          risk: roundNum(athDrawdown.risk, 1),
        } : null,
      },
      halvingMining: {
        halving: {
          weeksSince: halving.weeksSince,
          daysSince: halving.daysSince,
          totalWeeks: halving.totalWeeks,
          zone: halving.zone,
          distanceLabel: halving.distanceLabel,
          lastHalvingDate: halving.lastHalvingDate.toISOString().slice(0, 10),
          risk: roundNum(halving.risk, 1),
        },
        hashRibbons: hashRibbons?.hasData ? {
          status: hashRibbons.status,
          signal: hashRibbons.signal,
          sma30Eh: roundNum(hashRibbons.sma30 / 1e18, 1),
          sma60Eh: roundNum(hashRibbons.sma60 / 1e18, 1),
          deltaPct: roundNum(hashRibbons.deltaPct, 2),
          isCapitulating: hashRibbons.isCapitulating,
          recovering: hashRibbons.recovering,
          justRecovered: hashRibbons.justRecovered,
          risk: roundNum(hashRibbons.risk, 1),
        } : null,
        difficulty: difficultyData?.hasData ? {
          adjustmentPct: roundNum(difficultyData.adjustment, 2),
          signal: difficultyData.signal,
          risk: roundNum(difficultyData.risk, 1),
        } : null,
        networkHashrateEh: hashNum > 0 ? roundNum(hashNum / 1e9, 1) : null,
      },
      macro: {
        realYield10y: realYieldSignal ? {
          pct: roundNum(realYieldSignal.value, 2),
          change30dPp: roundNum(realYieldSignal.change30d, 2),
          change90dPp: roundNum(realYieldSignal.change90d, 2),
          signal: realYieldSignal.signal,
          risk: roundNum(realYieldSignal.risk, 1),
        } : null,
        m2MoneySupply: m2Signal ? {
          trillionsUsd: roundNum(m2Signal.value / 1000, 2),
          yoyChangePct: roundNum(m2Signal.yoyChange, 2),
          signal: m2Signal.signal,
          risk: roundNum(m2Signal.risk, 1),
        } : null,
        fedBalanceSheet: fedSignal ? {
          trillionsUsd: roundNum(fedSignal.value / 1e6, 2),
          change4wPct: roundNum(fedSignal.monthlyChange, 2),
          signal: fedSignal.signal,
          risk: roundNum(fedSignal.risk, 1),
        } : null,
        dxy: dxySignal ? {
          value: roundNum(dxySignal.value, 2),
          signal: dxySignal.signal,
          risk: roundNum(dxySignal.risk, 1),
        } : null,
      },
      tactical: {
        fearGreed: fearGreed ? {
          value: fearGreed.value,
          classification: fearGreed.classification,
          trend: fearGreed.trend,
          signal: fearGreed.signal,
        } : null,
        futures: futuresData ? {
          fundingRatePct: roundNum(futuresData.fundingRate * 100, 4),
          fundingSignal: futuresData.frSignal,
          longShortRatio: roundNum(futuresData.lsRatio, 2),
          longShortSignal: futuresData.lsSignal,
          takerBuySellRatio: roundNum(futuresData.takerRatio, 3),
          takerSignal: futuresData.takerSignal,
          openInterestBtc: roundNum(futuresData.openInterest, 1),
          source: futuresData.source || 'Binance',
        } : null,
        rsiDaily: roundNum(rsiDaily, 1),
        rsiWeekly: roundNum(rsiWeekly, 1),
        divergence,
        btcDominancePct: globalData?.data ? roundNum(globalData.data.market_cap_percentage.btc, 2) : null,
        totalMarketCapTrillionsUsd: globalData?.data ? roundNum(globalData.data.total_market_cap.usd / 1e12, 2) : null,
        usdtDominance: usdtDominance ? {
          pct: roundNum(usdtDominance.dominance, 2),
          usdtMarketCapBillionsUsd: roundNum(usdtDominance.usdtMC / 1e9, 1),
          signal: usdtDominance.signal,
        } : null,
        mempoolPendingTx: mempoolCount,
      },
    },
    feedHealth,
  };
}

/**
 * Fetch all live, on-chain, and macro feeds in parallel and compute the full snapshot.
 */
async function computeLiveSnapshot(options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const fredApiKey = options.fredApiKey !== undefined ? options.fredApiKey : process.env.FRED_API_KEY;

  const [
    priceRes, globalRes, usdtRes, fearGreedRes, hash3dRes, mempoolRes, futuresRes,
    dailyRes, weeklyRes, onchainRes, hr3mRes, m2Res, fedRes, realYieldRes, dxyRes, chainRes,
  ] = await Promise.allSettled([
    fetchBTCPrice(fetchImpl),
    fetchGlobal(fetchImpl),
    fetchUSDTData(fetchImpl),
    fetchFearGreed(fetchImpl),
    fetchHashRate3D(fetchImpl),
    fetchMempoolSafe(fetchImpl),
    fetchFuturesData(fetchImpl),
    fetchDailyCandles(fetchImpl, 1500),
    fetchWeeklyCandles(fetchImpl, 500),
    onchainApi.fetchOnChainMetrics({ fetchImpl, timeoutMs: 8000 }).catch(() => null),
    fetchHashRate3MFull(fetchImpl),
    fetchFredSeriesDirect(fetchImpl, 'M2SL', fredApiKey),
    fetchFredSeriesDirect(fetchImpl, 'WALCL', fredApiKey),
    fetchFredSeriesDirect(fetchImpl, 'DFII10', fredApiKey),
    fetchDXY(fetchImpl),
    fetchChainStats(fetchImpl),
  ]);

  if (priceRes.status !== 'fulfilled' || !priceRes.value?.price) {
    throw new Error('Price feed unavailable');
  }

  return assembleSnapshot({
    priceData: priceRes.value,
    globalData: globalRes.status === 'fulfilled' ? globalRes.value : null,
    usdtData: usdtRes.status === 'fulfilled' ? usdtRes.value : null,
    fearGreedRaw: fearGreedRes.status === 'fulfilled' ? fearGreedRes.value : null,
    hashNum: hash3dRes.status === 'fulfilled' ? hash3dRes.value : 0,
    mempoolRaw: mempoolRes.status === 'fulfilled' ? mempoolRes.value : null,
    futuresData: futuresRes.status === 'fulfilled' ? futuresRes.value : null,
    dailyCandles: dailyRes.status === 'fulfilled' ? dailyRes.value : [],
    weeklyCandles: weeklyRes.status === 'fulfilled' ? weeklyRes.value : [],
    onchainData: onchainRes.status === 'fulfilled' ? onchainRes.value : null,
    hr3mFull: hr3mRes.status === 'fulfilled' ? hr3mRes.value : null,
    m2Raw: m2Res.status === 'fulfilled' ? m2Res.value : null,
    fedRaw: fedRes.status === 'fulfilled' ? fedRes.value : null,
    realYieldRaw: realYieldRes.status === 'fulfilled' ? realYieldRes.value : null,
    dxyVal: dxyRes.status === 'fulfilled' ? dxyRes.value : null,
    chainStats: chainRes.status === 'fulfilled' ? chainRes.value : null,
  }, options);
}

/**
 * Compact, token-efficient summary ideal for LLM agent prompts and quick checks.
 */
function buildSummary(snapshot) {
  const ind = snapshot.indicators;
  return {
    schemaVersion: snapshot.schemaVersion,
    generatedAt: snapshot.generatedAt,
    price: snapshot.price,
    verdict: {
      cycleRisk: snapshot.verdict.cycleRisk,
      action: snapshot.verdict.action,
      subtitle: snapshot.verdict.subtitle,
      weights: snapshot.verdict.weights,
      categories: Object.fromEntries(
        snapshot.verdict.categories.map(c => [c.key, { score: c.score, sharePct: c.sharePct }]),
      ),
    },
    tactical: snapshot.tactical,
    keyMetrics: {
      mvrvZScore: ind.onchain.mvrvZScore?.value ?? null,
      nuplPct: ind.onchain.nupl?.pct ?? null,
      nuplPhase: ind.onchain.nupl?.phase ?? null,
      puellMultiple: ind.onchain.puellMultiple?.value ?? null,
      deltaPriceUsd: ind.onchain.deltaCap?.deltaPriceUsd ?? null,
      wma200Multiple: ind.cycleModels.wma200?.multiple ?? null,
      piCycleRatio: ind.cycleModels.piCycle?.ratio ?? null,
      athDrawdownPct: ind.cycleModels.athDrawdown?.drawdownPct ?? null,
      halvingWeek: ind.halvingMining.halving.weeksSince,
      halvingZone: ind.halvingMining.halving.zone,
      hashRibbons: ind.halvingMining.hashRibbons?.status ?? null,
      fearGreed: ind.tactical.fearGreed?.value ?? null,
      rsiDaily: ind.tactical.rsiDaily,
      rsiWeekly: ind.tactical.rsiWeekly,
    },
    feedHealth: snapshot.feedHealth,
  };
}

/**
 * Extract a single named section from a full snapshot.
 */
function pickSection(snapshot, section) {
  const key = String(section || '').toLowerCase();
  if (!VALID_SECTIONS.has(key)) return null;
  const base = {
    schemaVersion: snapshot.schemaVersion,
    generatedAt: snapshot.generatedAt,
    price: snapshot.price,
    section: key,
  };
  switch (key) {
    case 'verdict': return { ...base, verdict: snapshot.verdict, tactical: snapshot.tactical };
    case 'onchain': return { ...base, onchain: snapshot.indicators.onchain };
    case 'models': return { ...base, cycleModels: snapshot.indicators.cycleModels };
    case 'halving': return { ...base, halvingMining: snapshot.indicators.halvingMining };
    case 'macro': return { ...base, macro: snapshot.indicators.macro };
    case 'tactical': return { ...base, tactical: snapshot.tactical, indicators: snapshot.indicators.tactical };
    case 'health': return { ...base, feedHealth: snapshot.feedHealth };
    default: return null;
  }
}

function fmtUsd(v, decimals = 0) {
  if (v == null || !Number.isFinite(v)) return '—';
  return '$' + Number(v).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fmtSigned(v, suffix = '', decimals = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(decimals)}${suffix}`;
}

/**
 * Render a clean, agent- and human-readable Markdown report.
 */
function formatMarkdown(snapshot, options = {}) {
  const { summary = false } = options;
  const p = snapshot.price;
  const v = snapshot.verdict;
  const t = snapshot.tactical;
  const h = snapshot.feedHealth;
  const ind = snapshot.indicators;

  const lines = [
    `# BTC 4-Year Cycle Engine Snapshot`,
    `- **Timestamp**: ${snapshot.generatedAt}`,
    `- **BTC Price**: ${fmtUsd(p.usd, 2)} (${fmtSigned(p.change24hPct, '%', 2)} 24h · ${p.source})`,
    `- **4-Year Cycle Verdict**: **${v.action}** — Cycle Risk **${v.cycleRisk}/100** (${v.subtitle})`,
    `- **Tactical Entry Timing**: **${t.label}** (${t.score}/100 — separate from Cycle Risk)`,
    `- **Feed Health**: ${h.live}/${h.total} live` +
      (h.fallbacks.length ? ` · fallbacks: ${h.fallbacks.join(', ')}` : '') +
      (h.failed.length ? ` · unavailable: ${h.failed.join(', ')}` : ''),
    '',
    '## Category Breakdown',
  ];

  for (const c of v.categories) {
    const sc = c.score != null ? `${c.score}/100` : 'N/A';
    const items = c.items.filter(i => i.risk != null).map(i => `${i.name}: ${i.risk}`).join(', ');
    lines.push(`- **${c.label}** (weight ${c.weight}, share ${c.sharePct}%): **${sc}**${items ? ` — ${items}` : ''}`);
  }

  if (summary) return lines.join('\n');

  lines.push('', '## On-Chain Valuation');
  const oc = ind.onchain;
  if (oc.mvrvZScore) lines.push(`- **MVRV Z-Score**: ${fmtSigned(oc.mvrvZScore.value)} (MVRV ${oc.mvrvZScore.mvrvRatio ?? '—'}× · ${oc.mvrvZScore.source} · risk ${oc.mvrvZScore.risk})`);
  if (oc.nupl) lines.push(`- **NUPL**: ${fmtSigned(oc.nupl.pct, '%', 1)} (${oc.nupl.phase} · ${oc.nupl.source} · risk ${oc.nupl.risk})`);
  if (oc.puellMultiple) lines.push(`- **Puell Multiple**: ${oc.puellMultiple.value} (${oc.puellMultiple.source} · risk ${oc.puellMultiple.risk})`);
  if (oc.deltaCap) lines.push(`- **Delta Cap**: Delta Price ${fmtUsd(oc.deltaCap.deltaPriceUsd)} (${oc.deltaCap.priceToDeltaRatio}× Price/Delta · risk ${oc.deltaCap.risk})`);
  if (oc.realizedPrice) lines.push(`- **Realized Price**: ${fmtUsd(oc.realizedPrice.usd)} (${fmtSigned(oc.realizedPrice.premiumPct, '%', 1)} premium)`);

  lines.push('', '## Cycle Price Models');
  const cm = ind.cycleModels;
  if (cm.wma200) lines.push(`- **200-Week MA**: ${cm.wma200.multiple}× (200W MA ${fmtUsd(cm.wma200.sma200wUsd)} · risk ${cm.wma200.risk})`);
  if (cm.piCycle) lines.push(`- **Pi Cycle**: ratio ${cm.piCycle.ratio} (dist ${fmtSigned(cm.piCycle.distPct, '%', 1)} · top line ${fmtUsd(cm.piCycle.topLineUsd)} · risk ${cm.piCycle.risk})`);
  if (cm.ma2yMultiplier) lines.push(`- **2-Year MA Multiplier**: ${cm.ma2yMultiplier.multiple}× (buy ${fmtUsd(cm.ma2yMultiplier.buyLineUsd)} / sell 5× ${fmtUsd(cm.ma2yMultiplier.sellLineUsd)} · risk ${cm.ma2yMultiplier.risk})`);
  if (cm.mayerMultiple) lines.push(`- **Mayer Multiple**: ${cm.mayerMultiple.multiple}× (200D SMA ${fmtUsd(cm.mayerMultiple.sma200dUsd)} · risk ${cm.mayerMultiple.risk})`);
  if (cm.powerLaw) lines.push(`- **Power Law**: ${cm.powerLaw.ratioToFair}× Fair (fair ${fmtUsd(cm.powerLaw.fairValueUsd)} · floor ${fmtUsd(cm.powerLaw.supportUsd)} · risk ${cm.powerLaw.risk})`);
  if (cm.athDrawdown) lines.push(`- **ATH Drawdown**: ${cm.athDrawdown.drawdownPct}% (ATH ${fmtUsd(cm.athDrawdown.athUsd)} · risk ${cm.athDrawdown.risk})`);

  lines.push('', '## Halving & Mining');
  const hm = ind.halvingMining;
  lines.push(`- **Halving Cycle**: Week ${hm.halving.weeksSince}/${hm.halving.totalWeeks} — ${hm.halving.zone} (${hm.halving.distanceLabel} · risk ${hm.halving.risk})`);
  if (hm.hashRibbons) lines.push(`- **Hash Ribbons**: ${hm.hashRibbons.status} (30D ${hm.hashRibbons.sma30Eh} EH/s vs 60D ${hm.hashRibbons.sma60Eh} EH/s · risk ${hm.hashRibbons.risk})`);
  if (hm.difficulty) lines.push(`- **Difficulty Adjustment**: ${fmtSigned(hm.difficulty.adjustmentPct, '%', 2)} (risk ${hm.difficulty.risk})`);
  if (hm.networkHashrateEh != null) lines.push(`- **Network Hashrate**: ${hm.networkHashrateEh} EH/s`);

  lines.push('', '## Macro Liquidity');
  const mc = ind.macro;
  if (mc.realYield10y) lines.push(`- **10Y Real Yield (DFII10)**: ${mc.realYield10y.pct}% (30d ${fmtSigned(mc.realYield10y.change30dPp, 'pp', 2)} · risk ${mc.realYield10y.risk})`);
  if (mc.m2MoneySupply) lines.push(`- **US M2 (M2SL)**: $${mc.m2MoneySupply.trillionsUsd}T (YoY ${fmtSigned(mc.m2MoneySupply.yoyChangePct, '%', 2)} · risk ${mc.m2MoneySupply.risk})`);
  if (mc.fedBalanceSheet) lines.push(`- **Fed Balance Sheet (WALCL)**: $${mc.fedBalanceSheet.trillionsUsd}T (4wk Δ ${fmtSigned(mc.fedBalanceSheet.change4wPct, '%', 2)} · risk ${mc.fedBalanceSheet.risk})`);
  if (mc.dxy) lines.push(`- **DXY**: ${mc.dxy.value} (${mc.dxy.signal} · risk ${mc.dxy.risk})`);
  if (!mc.realYield10y && !mc.m2MoneySupply && !mc.fedBalanceSheet) {
    lines.push('- *FRED macro series unavailable (check FRED_API_KEY).*');
  }

  lines.push('', '## Tactical Timing (Short-Term, Separate)');
  const tc = ind.tactical;
  if (tc.fearGreed) lines.push(`- **Fear & Greed**: ${tc.fearGreed.value} (${tc.fearGreed.classification}, trend ${fmtSigned(tc.fearGreed.trend, '', 0)})`);
  if (tc.futures) lines.push(`- **Binance Perps**: Funding ${tc.futures.fundingRatePct}% · L/S ${tc.futures.longShortRatio} · Taker ${tc.futures.takerBuySellRatio} · OI ${tc.futures.openInterestBtc} BTC`);
  if (tc.rsiDaily != null || tc.rsiWeekly != null) lines.push(`- **RSI (14)**: Daily ${tc.rsiDaily ?? '—'} · Weekly ${tc.rsiWeekly ?? '—'} · Divergence: ${tc.divergence?.bullish ? 'Bullish' : tc.divergence?.bearish ? 'Bearish' : 'None'}`);
  if (tc.btcDominancePct != null) lines.push(`- **Dominance**: BTC ${tc.btcDominancePct}%` + (tc.usdtDominance ? ` · USDT ${tc.usdtDominance.pct}%` : ''));

  return lines.join('\n');
}

module.exports = {
  SCHEMA_VERSION,
  VALID_SECTIONS,
  parseWeights,
  assembleSnapshot,
  computeLiveSnapshot,
  buildSummary,
  pickSection,
  formatMarkdown,
};
