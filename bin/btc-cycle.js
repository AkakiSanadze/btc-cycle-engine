#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const engine = require('../lib/engine.js');

const DEFAULT_REMOTE_URL = 'https://btc-cycle-engine.vercel.app';
const REPO_ROOT = path.resolve(__dirname, '..');

function loadLocalEnv(rootDir = REPO_ROOT) {
  for (const filename of ['.env.local', '.env']) {
    const filePath = path.join(rootDir, filename);
    if (!fs.existsSync(filePath)) continue;
    let raw;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  }
}

function parseArgs(argv) {
  const opts = {
    help: false,
    json: false,
    summary: false,
    markdown: false,
    remote: false,
    url: DEFAULT_REMOTE_URL,
    section: null,
    weights: null,
    weightOverrides: {},
    maxRisk: null,
    minRisk: null,
    expectAction: null,
    fresh: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--summary' || arg === '-s') opts.summary = true;
    else if (arg === '--markdown' || arg === '--md') opts.markdown = true;
    else if (arg === '--remote' || arg === '-r') opts.remote = true;
    else if (arg === '--fresh') opts.fresh = true;
    else if (arg === '--url' && argv[i + 1]) { opts.remote = true; opts.url = argv[++i]; }
    else if (arg === '--section' && argv[i + 1]) opts.section = argv[++i].toLowerCase();
    else if (arg === '--weights' && argv[i + 1]) opts.weights = argv[++i];
    else if (arg === '--onchain' && argv[i + 1]) opts.weightOverrides.onchain = argv[++i];
    else if ((arg === '--models' || arg === '--cycle-models') && argv[i + 1]) opts.weightOverrides.cycleModels = argv[++i];
    else if ((arg === '--halving' || arg === '--halving-mining') && argv[i + 1]) opts.weightOverrides.halvingMining = argv[++i];
    else if (arg === '--macro' && argv[i + 1]) opts.weightOverrides.macro = argv[++i];
    else if (arg === '--max-risk' && argv[i + 1]) opts.maxRisk = Number(argv[++i]);
    else if (arg === '--min-risk' && argv[i + 1]) opts.minRisk = Number(argv[++i]);
    else if (arg === '--expect-action' && argv[i + 1]) opts.expectAction = argv[++i].toUpperCase();
    else if (arg === 'status' || arg === 'verdict') {
      if (arg === 'verdict') opts.summary = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  if (opts.section && !engine.VALID_SECTIONS.has(opts.section)) {
    throw new Error(`Invalid --section "${opts.section}". Expected one of: ${[...engine.VALID_SECTIONS].join(', ')}`);
  }

  return opts;
}

function getHelpText() {
  return [
    'btc-cycle — BTC 4-Year Cycle Engine CLI',
    '',
    'Usage:',
    '  btc-cycle [status|verdict] [options]',
    '',
    'Options:',
    '  --json                      Output structured JSON (pipeable to jq)',
    '  -s, --summary               Compact summary (token-efficient for agents)',
    '  --markdown, --md            Markdown report (default when --json not set)',
    '  --section <name>            Single section JSON: verdict|onchain|models|halving|macro|tactical|health',
    '  --weights <a,b,c,d>         Custom category weights (onchain,cycleModels,halvingMining,macro; 0-50)',
    '  --onchain <n>               Override On-Chain weight (0-50)',
    '  --models <n>                Override Cycle Price Models weight (0-50)',
    '  --halving <n>               Override Halving & Mining weight (0-50)',
    '  --macro <n>                 Override Macro Liquidity weight (0-50)',
    '  -r, --remote                Fetch from deployed Agent API instead of computing locally',
    '  --url <base-url>            Custom Agent API base URL (implies --remote)',
    '  --fresh                     Bypass edge cache when using --remote',
    '  --max-risk <N>              Exit with code 2 if cycleRisk > N (for alerting/cron)',
    '  --min-risk <N>              Exit with code 2 if cycleRisk < N (for alerting/cron)',
    '  --expect-action <ACTION>    Exit with code 2 if verdict action differs (e.g. ACCUMULATE)',
    '  -h, --help                  Show this help message',
    '',
    'Examples:',
    '  btc-cycle --summary',
    '  btc-cycle --json --summary',
    '  btc-cycle --remote --json --weights 40,30,15,15',
    '  btc-cycle --section onchain --json',
  ].join('\n');
}

async function fetchRemoteSnapshot(opts, weights) {
  const base = opts.url.replace(/\/+$/, '');
  const params = new URLSearchParams();
  params.set('view', 'full');
  params.set('format', 'json');
  params.set('weights', `${weights.onchain},${weights.cycleModels},${weights.halvingMining},${weights.macro}`);
  if (opts.fresh) params.set('fresh', '1');

  const endpoint = `${base}/api/state?${params.toString()}`;
  const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? AbortSignal.timeout(15000)
    : undefined;
  const res = await fetch(endpoint, signal ? { signal } : {});
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Remote API ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

function evaluateThresholds(snapshot, opts) {
  const risk = snapshot.verdict?.cycleRisk;
  const action = snapshot.verdict?.action;
  if (opts.maxRisk != null && Number.isFinite(opts.maxRisk) && risk > opts.maxRisk) return 2;
  if (opts.minRisk != null && Number.isFinite(opts.minRisk) && risk < opts.minRisk) return 2;
  if (opts.expectAction && action && action.toUpperCase() !== opts.expectAction) return 2;
  return 0;
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(getHelpText() + '\n');
    return 0;
  }

  const weights = opts.weights
    ? engine.parseWeights(opts.weights)
    : engine.parseWeights(opts.weightOverrides);

  let snapshot;
  if (opts.remote) {
    snapshot = await fetchRemoteSnapshot(opts, weights);
  } else {
    loadLocalEnv();
    snapshot = await engine.computeLiveSnapshot({ weights });
  }

  if (opts.section) {
    const slice = engine.pickSection(snapshot, opts.section);
    process.stdout.write(JSON.stringify(slice, null, 2) + '\n');
  } else if (opts.json) {
    const out = opts.summary ? engine.buildSummary(snapshot) : snapshot;
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  } else {
    process.stdout.write(engine.formatMarkdown(snapshot, { summary: opts.summary }) + '\n');
  }

  return evaluateThresholds(snapshot, opts);
}

if (require.main === module) {
  main().then(code => {
    process.exitCode = code;
  }).catch(err => {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, loadLocalEnv, evaluateThresholds, getHelpText, main };
