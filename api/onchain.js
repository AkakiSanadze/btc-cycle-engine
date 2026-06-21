/**
 * /api/onchain — Real Bitcoin on-chain metrics from CoinMetrics Community API (FREE, no key)
 * 
 * Returns: MVRV ratio, Realized Price, NUPL, MVRV Z-Score, Puell Multiple
 * All computed from real on-chain data, NOT proxies.
 * 
 * CoinMetrics Community API: https://docs.coinmetrics.io/community-api
 */
module.exports = async (req, res) => {
  // CORS + cache
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=7200');

  const BASE = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics';
  const METRICS = 'CapMVRVCur,CapMrktCurUSD,SplyCur,PriceUSD,IssTotUSD,TxTfrCnt';
  const TODAY = new Date().toISOString().slice(0, 10);
  // Go back ~3 years for good Z-Score baseline
  const START = new Date(Date.now() - 365 * 3 * 86400000).toISOString().slice(0, 10);

  try {
    const allData = [];
    let nextToken = null;
    let pages = 0;
    const MAX_PAGES = 15; // 15 × 100 = 1500 days max

    // Paginate backwards from today
    while (pages < MAX_PAGES) {
      let url = `${BASE}?assets=btc&metrics=${METRICS}&frequency=1d&start_time=${START}&end_time=${TODAY}`;
      if (nextToken) {
        url += `&next_page_token=${nextToken}`;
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

    // Sort chronologically
    allData.sort((a, b) => a.time.localeCompare(b.time));

    // Compute metrics
    const mvrvSeries = [];
    const issuanceSeries = [];
    const priceSeries = [];
    const txSeries = [];

    for (const row of allData) {
      if (row.CapMVRVCur) mvrvSeries.push({ time: row.time.slice(0, 10), mvrv: parseFloat(row.CapMVRVCur) });
      if (row.IssTotUSD) issuanceSeries.push({ time: row.time.slice(0, 10), iss: parseFloat(row.IssTotUSD) });
      if (row.PriceUSD) priceSeries.push({ time: row.time.slice(0, 10), price: parseFloat(row.PriceUSD) });
      if (row.TxTfrCnt) txSeries.push({ time: row.time.slice(0, 10), tx: parseFloat(row.TxTfrCnt) });
    }

    // Find the most recent record that has MVRV data
    let latestMvrv = NaN, latestMktCap = NaN, latestSupply = NaN, latestPrice = NaN;
    let latestTime = '';
    for (let i = allData.length - 1; i >= 0; i--) {
      const row = allData[i];
      if (row.CapMVRVCur && row.CapMrktCurUSD && row.SplyCur) {
        latestMvrv = parseFloat(row.CapMVRVCur);
        latestMktCap = parseFloat(row.CapMrktCurUSD);
        latestSupply = parseFloat(row.SplyCur);
        latestPrice = row.PriceUSD ? parseFloat(row.PriceUSD) : NaN;
        latestTime = row.time.slice(0, 10);
        break;
      }
    }

    if (isNaN(latestMvrv) || mvrvSeries.length < 30) {
      throw new Error('Insufficient MVRV data from CoinMetrics');
    }

    const mvrv = latestMvrv;
    const mktCap = latestMktCap;
    const supply = latestSupply;
    const price = latestPrice;

    // Realized Cap = MarketCap / MVRV
    const realizedCap = mktCap / mvrv;
    const realizedPrice = realizedCap / supply;

    // NUPL = (MarketCap - RealizedCap) / MarketCap = (MVRV - 1) / MVRV
    const nupl = (mvrv - 1) / mvrv;

    // MVRV Z-Score: (current MVRV - mean) / std over available history
    const mvrvVals = mvrvSeries.map(m => m.mvrv);
    const mean = mvrvVals.reduce((a, b) => a + b, 0) / mvrvVals.length;
    const variance = mvrvVals.reduce((s, v) => s + (v - mean) ** 2, 0) / mvrvVals.length;
    const std = Math.sqrt(variance);
    const zScore = std > 0 ? (mvrv - mean) / std : 0;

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

    // Transaction Count: latest value + 30d average for comparison
    let txCount = 0;
    let txAvg30d = 0;
    let txSignal = 'neutral';
    if (txSeries.length > 0) {
      txCount = txSeries[txSeries.length - 1].tx;
      if (txSeries.length >= 30) {
        const last30 = txSeries.slice(-30).map(t => t.tx);
        txAvg30d = last30.reduce((a, b) => a + b, 0) / 30;
        // Signal: if current > 1.2x avg = high activity (bullish), < 0.8x = low (bearish)
        const ratio = txAvg30d > 0 ? txCount / txAvg30d : 1;
        txSignal = ratio > 1.2 ? 'bullish' : ratio < 0.8 ? 'bearish' : 'neutral';
      }
    }

    // NUPL label
    const nuplLabel = nupl > 0.5 ? 'Euphoria' : nupl > 0.25 ? 'Belief' : nupl > 0 ? 'Hope' : 'Capitulation';

    // Signal mapping
    // MVRV: >3.5 = top (bearish), <1 = bottom (bullish)
    // NUPL: >0.5 = euphoria/top, <0 = capitulation/bottom
    // Z-Score: >7 = top, <0 = bottom
    // Puell: >4 = top, <0.5 = bottom
    let mvrvSignal = mvrv > 3.5 ? 'bearish' : mvrv < 1.0 ? 'bullish' : 'neutral';
    let nuplSignal = nupl > 0.5 ? 'bearish' : nupl < 0 ? 'bullish' : 'neutral';
    let zSignal = zScore > 7 ? 'bearish' : zScore < 0 ? 'bullish' : 'neutral';
    let puellSignal = puell > 4 ? 'bearish' : puell < 0.5 ? 'bullish' : 'neutral';

    res.json({
      success: true,
      source: 'CoinMetrics Community API (real on-chain data)',
      date: latestTime,
      records: allData.length,
      historyDays: mvrvVals.length,
      metrics: {
        mvrv: { value: mvrv, signal: mvrvSignal, realizedCap, realizedPrice },
        nupl: { value: nupl, signal: nuplSignal, label: nuplLabel, realizedPrice },
        mvrvZScore: { value: zScore, signal: zSignal, mvrv, mean, std },
        puellMultiple: { value: puell, signal: puellSignal, todayIssuance, avgIssuance },
        txCount: { value: txCount, signal: txSignal, avg30d: txAvg30d },
      },
      price,
      marketCap: mktCap,
      supply,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};
