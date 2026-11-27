const ALLOWED_SERIES = new Set(['M2SL', 'WALCL', 'DFII10']);
const ALLOWED_ORIGINS = new Set([
  'https://btc-cycle-engine.vercel.app',
  'https://btc-cycle-engine-akaki-sanadzes-projects.vercel.app',
]);
const UPSTREAM_TIMEOUT_MS = 8000;

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

/**
 * Serverless proxy for FRED macroeconomic time series (M2SL, WALCL, DFII10).
 */
async function handler(req, res) {
  const origin = req.headers?.origin;
  if (isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).end();
  }
  if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const series = typeof req.query?.series === 'string' ? req.query.series.trim().toUpperCase() : '';
  if (!ALLOWED_SERIES.has(series)) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ error: 'Invalid or missing series parameter' });
  }

  const apiKey = process.env.FRED_API_KEY;
  if (!apiKey) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).json({ error: 'FRED_API_KEY is not configured' });
  }

  if (req.method === 'HEAD') {
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=7200');
    return res.status(200).end();
  }

  try {
    const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${series}&api_key=${encodeURIComponent(apiKey)}&file_type=json&sort_order=desc&limit=120`;
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
      : undefined;
    const r = await fetch(url, { signal });
    if (!r.ok) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(r.status).json({ error: `FRED API error: ${r.statusText}` });
    }
    const data = await r.json();
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=7200');
    return res.status(200).json(data);
  } catch (err) {
    const status = err?.name === 'TimeoutError' ? 504 : 500;
    res.setHeader('Cache-Control', 'no-store');
    return res.status(status).json({ error: err.message });
  }
}

handler.ALLOWED_SERIES = ALLOWED_SERIES;
handler.isAllowedOrigin = isAllowedOrigin;
module.exports = handler;
