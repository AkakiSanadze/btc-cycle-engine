const ALLOWED_SERIES = new Set(['M2SL', 'WALCL', 'DFII10']);
const UPSTREAM_TIMEOUT_MS = 8000;

/**
 * Serverless proxy for FRED macroeconomic time series (M2SL, WALCL, DFII10).
 */
async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=7200');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  if (req.method && req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const series = typeof req.query?.series === 'string' ? req.query.series.trim().toUpperCase() : '';
  if (!ALLOWED_SERIES.has(series)) {
    return res.status(400).json({ error: 'Invalid or missing series parameter' });
  }

  const apiKey = process.env.FRED_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'FRED_API_KEY is not configured' });
  }

  try {
    const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${series}&api_key=${encodeURIComponent(apiKey)}&file_type=json&sort_order=desc&limit=120`;
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
      : undefined;
    const r = await fetch(url, { signal });
    if (!r.ok) {
      return res.status(r.status).json({ error: `FRED API error: ${r.statusText}` });
    }
    const data = await r.json();
    return res.status(200).json(data);
  } catch (err) {
    const status = err?.name === 'TimeoutError' ? 504 : 500;
    return res.status(status).json({ error: err.message });
  }
}

handler.ALLOWED_SERIES = ALLOWED_SERIES;
module.exports = handler;
