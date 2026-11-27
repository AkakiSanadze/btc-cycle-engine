const BASE_URL = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics';
const METRICS = 'CapMVRVCur,CapMrktCurUSD,SplyCur,PriceUSD,IssTotUSD,TxTfrCnt';
const START_DATE = '2011-01-01';
const MAX_PAGES = 10;
const UPSTREAM_TIMEOUT_MS = 8000;

/**
 * Compute canonical Bitcoin on-chain valuation metrics from CoinMetrics daily rows.
 * Uses true David Puell Delta Cap: Realized Cap - Average Cap (all-time cumulative mean Market Cap).
 */
function computeOnChainMetrics(rawRows) {
  if (!Array.isArray(rawRows) || rawRows.length < 30) {
    throw new Error('Insufficient data from CoinMetrics');
  }

  const allData = [...rawRows].sort((a, b) => a.time.localeCompare(b.time));
  const mktCapVals = [];
  const issuanceSeries = [];
  const txSeries = [];

  for (const row of allData) {
    if (row.CapMrktCurUSD) {
      const mc = parseFloat(row.CapMrktCurUSD);
      if (isFinite(mc) && mc > 0) mktCapVals.push(mc);
    }
    if (row.IssTotUSD) {
      const iss = parseFloat(row.IssTotUSD);
      if (isFinite(iss)) issuanceSeries.push({ time: row.time.slice(0, 10), iss });
    }
    if (row.TxTfrCnt) {
      const tx = parseFloat(row.TxTfrCnt);
      if (isFinite(tx)) txSeries.push({ time: row.time.slice(0, 10), tx });
    }
  }

  let latestMvrv = NaN;
  let latestMktCap = NaN;
  let latestSupply = NaN;
  let latestPrice = NaN;
  let latestTime = '';

  for (let i = allData.length - 1; i >= 0; i--) {
    const row = allData[i];
    if (row.CapMVRVCur && row.CapMrktCurUSD && row.SplyCur) {
      const mvrvVal = parseFloat(row.CapMVRVCur);
      const mcVal = parseFloat(row.CapMrktCurUSD);
      const splyVal = parseFloat(row.SplyCur);
      if (isFinite(mvrvVal) && mvrvVal > 0 && isFinite(mcVal) && mcVal > 0 && isFinite(splyVal) && splyVal > 0) {
        latestMvrv = mvrvVal;
        latestMktCap = mcVal;
        latestSupply = splyVal;
        latestPrice = row.PriceUSD ? parseFloat(row.PriceUSD) : mcVal / splyVal;
        latestTime = row.time.slice(0, 10);
        break;
      }
    }
  }

  if (!isFinite(latestMvrv) || mktCapVals.length < 30) {
    throw new Error('Insufficient MVRV data from CoinMetrics');
  }

  const mvrv = latestMvrv;
  const mktCap = latestMktCap;
  const supply = latestSupply;
  const price = latestPrice;

  const realizedCap = mktCap / mvrv;
  const realizedPrice = realizedCap / supply;
  const nupl = (mvrv - 1) / mvrv;

  // Canonical MVRV Z-Score & Average Cap (mean Market Cap across full history)
  const averageCap = mktCapVals.reduce((a, b) => a + b, 0) / mktCapVals.length;
  const mcVar = mktCapVals.reduce((s, v) => s + (v - averageCap) ** 2, 0) / mktCapVals.length;
  const mcStd = Math.sqrt(mcVar);
  const zScore = mcStd > 0 ? (mktCap - realizedCap) / mcStd : 0;

  // True Delta Cap: Realized Cap - Average Cap (cycle floor valuation)
  const deltaCap = Math.max(0, realizedCap - averageCap);
  const deltaPrice = supply > 0 ? deltaCap / supply : 0;
  const deltaRatio = deltaCap > 0 ? mktCap / deltaCap : null;

  // Puell Multiple: today's issuance / 365d average issuance
  let puell = 0;
  let todayIssuance = 0;
  let avgIssuance = 0;
  if (issuanceSeries.length >= 365) {
    todayIssuance = issuanceSeries[issuanceSeries.length - 1].iss;
    const last365 = issuanceSeries.slice(-365).map(i => i.iss);
    avgIssuance = last365.reduce((a, b) => a + b, 0) / 365;
    puell = avgIssuance > 0 ? todayIssuance / avgIssuance : 0;
  }

  // Transaction Count: latest + 30d average
  let txCount = 0;
  let txAvg30d = 0;
  let txSignal = 'neutral';
  if (txSeries.length > 0) {
    txCount = txSeries[txSeries.length - 1].tx;
    if (txSeries.length >= 30) {
      const last30 = txSeries.slice(-30).map(t => t.tx);
      txAvg30d = last30.reduce((a, b) => a + b, 0) / 30;
      const ratio = txAvg30d > 0 ? txCount / txAvg30d : 1;
      txSignal = ratio > 1.2 ? 'bullish' : ratio < 0.8 ? 'bearish' : 'neutral';
    }
  }

  const nuplLabel = nupl > 0.5 ? 'Euphoria' : nupl > 0.25 ? 'Belief' : nupl > 0 ? 'Hope' : 'Capitulation';
  const mvrvSignal = mvrv > 3.5 ? 'bearish' : mvrv < 1.0 ? 'bullish' : 'neutral';
  const nuplSignal = nupl > 0.5 ? 'bearish' : nupl < 0 ? 'bullish' : 'neutral';
  const zSignal = zScore > 5.5 ? 'bearish' : zScore < 0.2 ? 'bullish' : 'neutral';
  const puellSignal = puell > 3.5 ? 'bearish' : puell < 0.5 ? 'bullish' : 'neutral';
  const deltaCapSignal = deltaRatio == null ? 'neutral' : deltaRatio <= 1.2 ? 'bullish' : deltaRatio >= 5.0 ? 'bearish' : 'neutral';

  return {
    success: true,
    source: 'CoinMetrics Community API',
    date: latestTime,
    records: allData.length,
    historyDays: mktCapVals.length,
    price,
    marketCap: mktCap,
    supply,
    metrics: {
      mvrv: { value: mvrv, signal: mvrvSignal, realizedCap, realizedPrice },
      nupl: { value: nupl, signal: nuplSignal, label: nuplLabel, realizedPrice },
      mvrvZScore: { value: zScore, signal: zSignal, mvrv },
      puellMultiple: { value: puell, signal: puellSignal, todayIssuance, avgIssuance },
      deltaCap: {
        value: deltaCap,
        deltaPrice,
        averageCap,
        ratio: deltaRatio,
        signal: deltaCapSignal,
      },
      txCount: { value: txCount, signal: txSignal, avg30d: txAvg30d },
    },
  };
}

async function fetchOnChainMetrics(options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || UPSTREAM_TIMEOUT_MS;
  const today = new Date().toISOString().slice(0, 10);

  const allData = [];
  let nextToken = null;
  let pages = 0;

  while (pages < MAX_PAGES) {
    let url = `${BASE_URL}?assets=btc&metrics=${METRICS}&frequency=1d&start_time=${START_DATE}&end_time=${today}&page_size=10000`;
    if (nextToken) {
      url += `&next_page_token=${encodeURIComponent(nextToken)}`;
    }
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
    const r = await fetchImpl(url, { signal });
    if (!r.ok) throw new Error(`CoinMetrics API ${r.status}`);
    const d = await r.json();
    const rows = d.data || [];
    allData.push(...rows);
    nextToken = d.next_page_token;
    pages++;
    if (!nextToken) break;
  }

  return computeOnChainMetrics(allData);
}

/**
 * /api/onchain — Real Bitcoin on-chain metrics from CoinMetrics Community API (FREE, no key).
 */
async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).end();
  }
  if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  if (req.method === 'HEAD') {
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=7200');
    return res.status(200).end();
  }

  try {
    const payload = await fetchOnChainMetrics();
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=7200');
    return res.status(200).json(payload);
  } catch (err) {
    const status = err?.name === 'TimeoutError' ? 504 : 500;
    res.setHeader('Cache-Control', 'no-store');
    return res.status(status).json({ success: false, error: err.message });
  }
}

handler.computeOnChainMetrics = computeOnChainMetrics;
handler.fetchOnChainMetrics = fetchOnChainMetrics;
module.exports = handler;
