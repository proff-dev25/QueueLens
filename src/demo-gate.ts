/**
 * npm run demo — scans the bundled fixture and fails the process unless the
 * golden finding set matches (CI-friendly gate).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { scan } from './engine/index';
import type { Severity } from './engine/types';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'fixtures/demo-worker');

/** Stable ids from the bundled demo-worker fixture (11 findings). */
const GOLDEN_IDS = [
  'Q001:analytics',
  'Q001:images',
  'Q001:logs-ex',
  'Q002:audit-trail',
  'Q002:billing',
  'Q003:reports',
  'Q004:images:resize',
  'Q005:repo',
  'Q006:billing',
  'Q006:reports',
  'Q007:maintenance',
] as const;

const GOLDEN_BY_SEVERITY: Record<Severity, number> = {
  critical: 0,
  high: 4,
  medium: 4,
  low: 1,
  info: 2,
};

function fail(msg: string): never {
  console.error(`✗ demo gate: ${msg}`);
  process.exit(1);
}

const report = await scan(FIXTURE);
const ids = report.findings.map((f) => f.id).sort();
const expected = [...GOLDEN_IDS].sort();

if (report.findings.length !== GOLDEN_IDS.length) {
  fail(`expected ${GOLDEN_IDS.length} findings, got ${report.findings.length}`);
}

const missing = expected.filter((id) => !ids.includes(id));
const goldenSet = new Set<string>(expected);
const extra = ids.filter((id) => !goldenSet.has(id));
if (missing.length || extra.length) {
  if (missing.length) console.error(`  missing: ${missing.join(', ')}`);
  if (extra.length) console.error(`  extra:   ${extra.join(', ')}`);
  fail('finding id set does not match golden fixture');
}

for (const sev of Object.keys(GOLDEN_BY_SEVERITY) as Severity[]) {
  const want = GOLDEN_BY_SEVERITY[sev];
  const got = report.stats.findingsBySeverity[sev] ?? 0;
  if (got !== want) fail(`severity ${sev}: expected ${want}, got ${got}`);
}

const tsx = path.join(ROOT, 'node_modules/.bin/tsx');
const child = spawnSync(tsx, [path.join(ROOT, 'src/cli/index.ts'), 'scan', 'fixtures/demo-worker'], {
  cwd: ROOT,
  stdio: 'inherit',
  env: process.env,
});

if (child.status !== 0) {
  fail(`scan subprocess exited ${child.status ?? 'unknown'}`);
}