/**
 * /api/onchain — Real Bitcoin on-chain metrics from CoinMetrics Community API (FREE, no key)
 *
 * Returns: MVRV ratio, Realized Price, NUPL, canonical MVRV Z-Score,
 * Puell Multiple, Delta Cap, and Daily Tx Count.
 */
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=7200');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const BASE = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics';
  const METRICS = 'CapMVRVCur,CapMrktCurUSD,SplyCur,PriceUSD,IssTotUSD,TxTfrCnt';
  const START = '2011-01-01';
  const TODAY = new Date().toISOString().slice(0, 10);

  try {
    const allData = [];
    let nextToken = null;
    let pages = 0;
    const MAX_PAGES = 10;

    while (pages < MAX_PAGES) {
      let url = `${BASE}?assets=btc&metrics=${METRICS}&frequency=1d&start_time=${START}&end_time=${TODAY}&page_size=10000`;
      if (nextToken) {
        url += `&next_page_token=${encodeURIComponent(nextToken)}`;
      }
      const r = await fetch(url);
      if (!r.ok) throw new Error(`CoinMetrics API ${r.status}`);
      const d = await r.json();
      const rows = d.data || [];
      allData.push(...rows);
      nextToken = d.next_page_token;
      pages++;
      if (!nextToken) break;
    }

    if (allData.length < 30) {
      throw new Error('Insufficient data from CoinMetrics');
    }

    allData.sort((a, b) => a.time.localeCompare(b.time));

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
          latestPrice = row.PriceUSD ? parseFloat(row.PriceUSD) : NaN;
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
    const deltaCap = mktCap - realizedCap;
    const deltaCapPct = mktCap > 0 ? (deltaCap / mktCap) * 100 : 0;

    // Canonical MVRV Z-Score: (MarketCap - RealizedCap) / StdDev(MarketCap across full history)
    const mcMean = mktCapVals.reduce((a, b) => a + b, 0) / mktCapVals.length;
    const mcVar = mktCapVals.reduce((s, v) => s + (v - mcMean) ** 2, 0) / mktCapVals.length;
    const mcStd = Math.sqrt(mcVar);
    const zScore = mcStd > 0 ? (mktCap - realizedCap) / mcStd : 0;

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
    const deltaCapSignal = deltaCapPct > 55 ? 'bearish' : deltaCapPct < 0 ? 'bullish' : 'neutral';

    return res.status(200).json({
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
        deltaCap: { value: deltaCap, pct: deltaCapPct, signal: deltaCapSignal },
        txCount: { value: txCount, signal: txSignal, avg30d: txAvg30d },
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};
