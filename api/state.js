const engine = require('../lib/engine.js');

const VALID_VIEWS = new Set(['full', 'summary']);
const VALID_FORMATS = new Set(['json', 'markdown', 'md', 'text']);

function extractWeightsFromQuery(query = {}) {
  if (typeof query.weights === 'string' && query.weights.trim()) {
    return engine.parseWeights(query.weights);
  }
  return engine.parseWeights({
    onchain: query.onchain,
    cycleModels: query.cycleModels ?? query.models,
    halvingMining: query.halvingMining ?? query.halving,
    macro: query.macro,
  });
}

/**
 * /api/state — Unified Agent API for the BTC 4-Year Cycle Engine.
 * Returns the exact same Cycle Risk (0-100), Verdict, 4 categories, Tactical Timing,
 * all 16-feed indicators, and Feed Health as the web dashboard.
 *
 * Query parameters:
 *   view=full|summary
 *   format=json|markdown|text
 *   section=verdict|onchain|models|halving|macro|tactical|health
 *   weights=35,30,20,15  (or onchain, cycleModels/models, halvingMining/halving, macro)
 *   fresh=1              (sets Cache-Control: no-store)
 */
async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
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

  const query = req.query || {};
  const view = String(query.view || 'full').trim().toLowerCase();
  const format = String(query.format || 'json').trim().toLowerCase();
  const section = query.section ? String(query.section).trim().toLowerCase() : '';
  const fresh = query.fresh === '1' || query.fresh === 'true';

  if (!VALID_VIEWS.has(view)) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ error: 'Invalid view parameter (expected full or summary)' });
  }
  if (!VALID_FORMATS.has(format)) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ error: 'Invalid format parameter (expected json, markdown, or text)' });
  }
  if (section && !engine.VALID_SECTIONS.has(section)) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({
      error: `Invalid section parameter (expected one of: ${[...engine.VALID_SECTIONS].join(', ')})`,
    });
  }

  const cacheHeader = fresh ? 'no-store' : 's-maxage=60, stale-while-revalidate=300';

  if (req.method === 'HEAD') {
    res.setHeader('Cache-Control', cacheHeader);
    return res.status(200).end();
  }

  try {
    const weights = extractWeightsFromQuery(query);
    const computeFn = handler._computeSnapshot || engine.computeLiveSnapshot;
    const snapshot = await computeFn({ weights });

    res.setHeader('Cache-Control', cacheHeader);

    if (format === 'markdown' || format === 'md' || format === 'text') {
      const md = engine.formatMarkdown(snapshot, { summary: view === 'summary' });
      res.setHeader('Content-Type', format === 'text' ? 'text/plain; charset=utf-8' : 'text/markdown; charset=utf-8');
      if (typeof res.send === 'function') return res.status(200).send(md);
      return res.status(200).end(md);
    }

    if (section) {
      return res.status(200).json(engine.pickSection(snapshot, section));
    }
    if (view === 'summary') {
      return res.status(200).json(engine.buildSummary(snapshot));
    }
    return res.status(200).json(snapshot);
  } catch (err) {
    const status = err?.name === 'TimeoutError' ? 504 : 500;
    res.setHeader('Cache-Control', 'no-store');
    return res.status(status).json({ error: err.message || 'Failed to compute BTC cycle state' });
  }
}

handler.extractWeightsFromQuery = extractWeightsFromQuery;
handler._computeSnapshot = null;
module.exports = handler;
