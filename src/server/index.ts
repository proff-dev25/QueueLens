import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { explainQueue, scan, VERSION } from '../engine/index';
import { probe } from '../engine/probe';
import type { QueueLensReport } from '../engine/types';
import { renderMarkdown, reportToMarkdown } from '../md';
/**
 * QueueLens web UI + JSON API (CLI ⇄ UI parity).
 * Every package-owned path is resolved via import.meta.url — never process.cwd().
 */

const PORT = Number(process.env.PORT) || 3103;

const HERE = path.dirname(fileURLToPath(import.meta.url)); // .../src/server
const PKG_ROOT = path.resolve(HERE, '..', '..');
const UI_DIR = fileURLToPath(new URL('../ui/', import.meta.url));
const DOCS_MD = fileURLToPath(new URL('../../docs/DOCS.md', import.meta.url));
const FIXTURE_DIR = fileURLToPath(new URL('../../fixtures/demo-worker', import.meta.url));
const INDEX_HTML = fileURLToPath(new URL('../ui/index.html', import.meta.url));

/* ---------- boot: scan the demo fixture, cache lastReport (non-fatal) ---------- */

let lastReport: QueueLensReport | null = null;
let bootError: string | null = null;

/* ---------------- scan history (pro feature, in-memory, newest first) ---------------- */

interface HistoryEntry {
  id: number;
  at: string;
  target: string;
  summary: string;
  report: QueueLensReport;
}
const HISTORY_LIMIT = 8;
const history: HistoryEntry[] = [];
let historySeq = 0;

function recordScan(report: QueueLensReport): void {
  history.unshift({
    id: ++historySeq,
    at: report.meta.generatedAt,
    target: report.meta.dir,
    summary: `${report.nodes.length} nodes · ${report.findings.length} finding(s) · ${report.meta.filesScanned} files`,
    report,
  });
  if (history.length > HISTORY_LIMIT) history.pop();
}

function remember(report: QueueLensReport): QueueLensReport {
  lastReport = report;
  recordScan(report);
  return report;
}

try {
  lastReport = await scan(FIXTURE_DIR);
  recordScan(lastReport);
} catch (err) {
  bootError = err instanceof Error ? err.message : String(err);
  console.warn(`[queuelens] boot scan failed (non-fatal): ${bootError}`);
}

/**
 * Resolve a user-supplied scan target (UI "scan any project" input).
 * Accepts absolute paths and paths relative to the QueueLens package root.
 * Throws with an actionable message when the target is not a directory.
 */
function resolveScanTarget(input: unknown): string {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('missing "path" in request body — e.g. { "path": "/home/z/my-project/devtools/envledger" }');
  }
  const raw = input.trim();
  const abs = path.resolve(raw.startsWith('/') ? raw : path.join(PKG_ROOT, raw));
  if (!fs.existsSync(abs)) throw new Error(`scan target does not exist: ${abs}`);
  if (!fs.statSync(abs).isDirectory()) throw new Error(`scan target is not a directory: ${abs}`);
  return abs;
}

async function getReport(): Promise<QueueLensReport> {
  if (!lastReport) lastReport = await scan(FIXTURE_DIR);
  return lastReport;
}

const app = express();
app.use(express.json({ limit: '256kb' }));

const api = express.Router();
api.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

api.get('/health', (_req, res) => {
  res.json({ ok: true, name: 'queuelens', version: VERSION, uptimeSec: Math.round(process.uptime()) });
});

api.get('/report', async (_req, res) => {
  try {
    res.json(await getReport());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

api.post('/scan', async (req, res) => {
  try {
    const body = (req.body ?? {}) as { path?: unknown };
    let target = FIXTURE_DIR;
    if (body.path !== undefined) {
      try {
        target = resolveScanTarget(body.path);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    lastReport = await scan(target);
    res.json(remember(lastReport));
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

api.post('/scan/reset', async (_req, res) => {
  try {
    lastReport = await scan(FIXTURE_DIR); // back to the bundled demo fixture
    res.json(remember(lastReport));
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

api.get('/history', (_req, res) => {
  res.json({
    entries: history.map((e) => ({ id: e.id, at: e.at, target: e.target, summary: e.summary, report: e.report })),
  });
});

api.get('/export', async (req, res) => {
  try {
    const report = await getReport();
    const format = req.query.format === 'md' ? 'md' : 'json';
    if (format === 'md') {
      res.set('Content-Type', 'text/markdown; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="queuelens-report.md"');
      res.send(reportToMarkdown(report));
      return;
    }
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="queuelens-report.json"');
    res.send(JSON.stringify(report, null, 2));
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

api.get('/graph', async (_req, res) => {
  try {
    const report = await getReport();
    res.json({ nodes: report.nodes, edges: report.edges, mermaid: report.mermaid });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

api.get('/explain/:queue', async (req, res) => {
  try {
    const report = await getReport();
    const result = explainQueue(report, req.params.queue);
    if (!result) {
      res.status(404).json({ error: `no queue or exchange named "${req.params.queue}"` });
      return;
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

api.post('/probe', async (req, res) => {
  // NEVER throws — the probe itself degrades gracefully, and any unexpected
  // error above it is caught here and reported as unreachable/skipped.
  try {
    const report = await getReport();
    const queueNames = report.nodes.filter((n) => n.kind === 'queue').map((n) => n.name);
    const redisUrl = typeof req.body?.redisUrl === 'string' && req.body.redisUrl.trim() ? req.body.redisUrl.trim() : undefined;
    const result = await probe(queueNames, redisUrl);
    res.json(result);
  } catch (err) {
    res.json({
      status: 'unreachable',
      message: err instanceof Error ? err.message : 'probe failed — static analysis only.',
    });
  }
});

api.get('/docs', (_req, res) => {
  try {
    const markdown = fs.readFileSync(DOCS_MD, 'utf8');
    res.json({ markdown, html: renderMarkdown(markdown) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.use('/api', api);

// GET / — inject the real port into the UI shell before serving
app.get('/', (_req, res) => {
  try {
    const html = fs.readFileSync(INDEX_HTML, 'utf8').replaceAll('__XT_PORT__', String(PORT));
    res.type('html').send(html);
  } catch (err) {
    res.status(500).send(`ui unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }
});

app.use(express.static(UI_DIR));

// unknown /api/* -> JSON 404 (static fallthrough reaches here for /api paths)
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'not found' });
});

// everything else -> JSON 404 too (keeps the tool API-shaped)
app.use((_req, res) => {
  res.status(404).json({ error: 'not found' });
});

app.listen(PORT, () => {
  const counts = lastReport
    ? `${lastReport.stats.queues} queues, ${lastReport.findings.length} findings cached`
    : `no cached report${bootError ? ` (${bootError})` : ''}`;
  console.log(`[queuelens] v${VERSION} listening on http://localhost:${PORT} — ${counts}`);
});
