export default async function handler(req, res) {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const series = req.query.series;
  if (!series) {
    return res.status(400).json({ error: 'Missing series parameter' });
  }

  try {
    const apiKey = process.env.FRED_API_KEY || 'REDACTED_FRED_API_KEY';
    const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${series}&api_key=${apiKey}&file_type=json&sort_order=desc`;
    const r = await fetch(url);
    if (!r.ok) {
      return res.status(r.status).json({ error: `FRED API error: ${r.statusText}` });
    }
    const data = await r.json();
    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
