const ALLOWED_SERIES = new Set(['M2SL', 'WALCL', 'DFII10']);

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=7200');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const series = typeof req.query?.series === 'string' ? req.query.series.trim().toUpperCase() : '';
  if (!ALLOWED_SERIES.has(series)) {
    return res.status(400).json({ error: 'Invalid or missing series parameter' });
  }

  try {
    const apiKey = process.env.FRED_API_KEY || 'REDACTED_FRED_API_KEY';
    const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${series}&api_key=${apiKey}&file_type=json&sort_order=desc&limit=120`;
    const r = await fetch(url);
    if (!r.ok) {
      return res.status(r.status).json({ error: `FRED API error: ${r.statusText}` });
    }
    const data = await r.json();
    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
