import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import { explainQueue, scan, VERSION } from '../engine/index';
import { probe } from '../engine/probe';
import { SEVERITIES } from '../engine/types';
import type { Finding, ProbeQueueCounts, QueueLensReport, Severity } from '../engine/types';

/* ---------- tiny ANSI helpers (no chalk dependency) ---------- */

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code: string, s: string): string => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s: string): string => paint('1', s);
const dim = (s: string): string => paint('2', s);
const amber = (s: string): string => paint('38;5;214', s);
const green = (s: string): string => paint('38;5;114', s);
const red = (s: string): string => paint('31', s);
const SEV_COLOR: Record<Severity, string> = {
  critical: '31',
  high: '38;5;208',
  medium: '33',
  low: '90',
  info: '38;5;245',
};
const sevPaint = (s: string, sev: Severity): string => paint(SEV_COLOR[sev], s);

const SEV_RANK: Record<Severity, number> = { critical: 5, high: 4, medium: 3, low: 2, info: 1 };

function fail(message: string, code: 1 | 2): never {
  console.error(red(`✗ ${message}`));
  process.exitCode = code;
  throw new StopError();
}

/** Sentinel used to unwind a command after setting an exit code. */
class StopError extends Error {}

async function loadReport(dir: string): Promise<QueueLensReport> {
  try {
    return await scan(dir);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err), 2);
  }
}

function readBaseline(file: string): Set<string> {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    fail(`baseline file not readable: ${file}`, 2);
  }
  try {
    const parsed = JSON.parse(raw) as { ids?: unknown };
    if (!parsed || !Array.isArray(parsed.ids)) throw new Error('expected {"ids": [...]}');
    return new Set(parsed.ids.filter((x): x is string => typeof x === 'string'));
  } catch (err) {
    fail(`invalid baseline file ${file}: ${err instanceof Error ? err.message : String(err)}`, 2);
  }
}

function pad(s: string, n: number): string {
  return s.length >= n ? s : s + ' '.repeat(n - s.length);
}

function printScanSummary(report: QueueLensReport): void {
  const s = report.stats;
  console.log();
  console.log(
    `  ${bold('QueueLens')} ${dim(`v${report.meta.version}`)} — scanned ${bold(String(report.meta.filesScanned))} files in ${dim(report.meta.dir)}`,
  );
  console.log(
    `  Topology  ${bold(String(s.queues))} queues · ${bold(String(s.exchanges))} exchange${s.exchanges === 1 ? '' : 's'} · ${bold(String(s.workers))} workers · ${bold(String(s.publishers))} publishers`,
  );
  const sevSummary = SEVERITIES.filter((x) => s.findingsBySeverity[x] > 0)
    .map((x) => `${sevPaint(String(s.findingsBySeverity[x]), x)} ${x}`)
    .join(dim(' · '));
  console.log(
    `  Findings  ${sevSummary || green('none')} ${dim(`— ${report.findings.length} total`)}`,
  );
  console.log();
  if (report.findings.length > 0) {
    const idWidth = Math.max(...report.findings.map((f) => f.id.length));
    const sevWidth = Math.max(...SEVERITIES.map((x) => x.length));
    for (const f of report.findings) {
      const loc = f.file ? dim(`${f.file}:${f.line ?? 0}`) : dim('repo-level');
      console.log(
        `  ${sevPaint(pad(f.severity.toUpperCase(), sevWidth), f.severity)}  ${sevPaint(pad(f.id, idWidth), f.severity)}  ${f.title}  ${loc}`,
      );
      console.log(`  ${pad('', sevWidth + idWidth + 5)}${dim('→ Fix: ')}${f.fix}`);
    }
    console.log();
    console.log(
      `  ${dim('CI gate:')} ${bold('queuelens audit')} ${dim(`— baseline: ${bold('queuelens baseline')}`)} ${dim('· docs: queuelens --help')}`,
    );
    console.log();
  }
}

const program = new Command();

program
  .name('queuelens')
  .description(
    'Static queue topology auditor for BullMQ & RabbitMQ codebases — find black-hole publishers, orphan consumers and topology rot before production does.',
  )
  .version(VERSION, '-V, --version', 'print version');

program
  .command('scan [dir]')
  .description('scan a repo and print a topology + findings summary')
  .option('--json', 'print the full JSON report instead of the colored summary')
  .option('--out <file>', 'also write the full JSON report to <file>')
  .action(async (dir: string = '.', opts: { json?: boolean; out?: string }) => {
    const report = await loadReport(dir);
    if (opts.out) {
      fs.writeFileSync(path.resolve(opts.out), `${JSON.stringify(report, null, 2)}\n`);
      console.error(green(`✓ report written to ${path.resolve(opts.out)}`));
    }
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printScanSummary(report);
    }
  });

program
  .command('audit [dir]')
  .description('CI gate: exit 1 when any finding severity is >= --max-severity')
  .option('--max-severity <level>', 'highest tolerated severity (critical|high|medium|low|info)', 'high')
  .option('--baseline <file>', 'JSON {ids:[...]} of accepted finding ids to exclude')
  .action(
    async (
      dir: string = '.',
      opts: { maxSeverity?: string; baseline?: string },
    ) => {
      const report = await loadReport(dir);
      const maxLevel = (opts.maxSeverity ?? 'high').toLowerCase() as Severity;
      if (!SEVERITIES.includes(maxLevel)) {
        fail(`unknown severity "${opts.maxSeverity}" — expected one of ${SEVERITIES.join('|')}`, 2);
      }
      const baseline = opts.baseline ? readBaseline(opts.baseline) : new Set<string>();
      const blocking = report.findings.filter(
        (f: Finding) => !baseline.has(f.id) && SEV_RANK[f.severity] >= SEV_RANK[maxLevel],
      );
      console.log(
        `  ${bold('QueueLens')} ${dim('audit')} — gate: findings >= ${sevPaint(maxLevel, maxLevel)}${baseline.size ? dim(` · baseline excludes ${baseline.size} id(s)`) : ''}`,
      );
      if (blocking.length > 0) {
        for (const f of blocking) {
          const loc = f.file ? dim(` ${f.file}:${f.line ?? 0}`) : dim(' repo-level');
          console.log(`  ${sevPaint(`● ${f.id}`, f.severity)} ${f.title}${loc}`);
          console.log(`    ${dim('→ Fix: ')}${f.fix}`);
        }
        console.log();
        console.log(`  ${red(`✗ ${blocking.length} blocking finding(s) at or above ${maxLevel}`)}`);
        process.exitCode = 1;
        return;
      }
      console.log(`  ${green('✓ no findings at or above')} ${maxLevel} ${dim(`(${report.findings.length} total, all tolerated)`)}`);
    },
  );

program
  .command('graph [dir]')
  .description('print the topology graph as mermaid (default) or JSON with --json')
  .option('--mermaid', 'mermaid flowchart output (default)', true)
  .option('--json', 'print graph JSON {nodes, edges, mermaid} instead')
  .action(async (dir: string = '.', opts: { mermaid?: boolean; json?: boolean }) => {
    const report = await loadReport(dir);
    if (opts.json) {
      console.log(JSON.stringify({ nodes: report.nodes, edges: report.edges, mermaid: report.mermaid }, null, 2));
    } else {
      console.log(report.mermaid);
    }
  });

program
  .command('explain <queueName> [dir]')
  .description('deep-dive on one queue or exchange: publishers, consumers, repeatables, findings')
  .action(async (queueName: string, dir: string = '.') => {
    const report = await loadReport(dir);
    const result = explainQueue(report, queueName);
    if (!result) {
      const known = report.nodes
        .filter((n) => n.kind === 'queue' || n.kind === 'exchange')
        .map((n) => n.name)
        .sort();
      console.error(red(`✗ no queue or exchange named "${queueName}" in ${report.meta.dir}`));
      console.error(`  ${dim('known names:')} ${known.join(', ') || '(none)'}`);
      process.exitCode = 1;
      return;
    }
    console.log();
    console.log(
      `  ${bold(result.queue)} ${dim(`(${result.kind})`)}${result.declaredAt ? dim(` declared at ${result.declaredAt.file}:${result.declaredAt.line}`) : ''}`,
    );
    console.log();
    console.log(`  ${bold('Publishers')}`);
    if (result.publishers.length === 0) console.log(`    ${dim('(none — nothing publishes to it)')}`);
    for (const p of result.publishers) {
      const opts = p.options ? dim(` ${JSON.stringify(p.options)}`) : '';
      console.log(`    ${p.file}:${p.line} ${p.jobName ? bold(p.jobName) : dim('(no job name)')}${opts}`);
    }
    console.log(`  ${bold('Consumers')}`);
    if (result.consumers.length === 0) console.log(`    ${dim('(none — black hole unless a consumer exists elsewhere)')}`);
    for (const w of result.consumers) console.log(`    worker ${bold(w.worker)} ${dim(`${w.file}:${w.line}`)}`);
    console.log(`  ${bold('Repeatables')}`);
    if (result.repeatables.length === 0) console.log(`    ${dim('(none)')}`);
    for (const r of result.repeatables) console.log(`    ${bold(r.jobName)} ${dim(`"${r.pattern}"`)} ${dim(`${r.file}:${r.line}`)}`);
    console.log(`  ${bold('Related findings')}`);
    if (result.findings.length === 0) console.log(`    ${green('✓ none')}`);
    for (const f of result.findings) {
      console.log(`    ${sevPaint(f.id, f.severity)} ${f.title}`);
      console.log(`    ${dim('→ Fix: ')}${f.fix}`);
    }
    console.log();
  });

program
  .command('probe [dir]')
  .description('live-probe Redis/BullMQ depth counters for every discovered queue')
  .option('--redis <url>', 'redis url (default $REDIS_URL or redis://127.0.0.1:6379)')
  .action(async (dir: string = '.', opts: { redis?: string }) => {
    const report = await loadReport(dir);
    const queueNames = report.nodes.filter((n) => n.kind === 'queue').map((n) => n.name);
    const result = await probe(queueNames, opts.redis);
    if (result.status === 'ok' && result.queues) {
      console.log();
      console.log(`  ${green('✓ redis reachable')} ${dim(`— ${queueNames.length} queue(s), live BullMQ counts:`)}`);
      console.log();
      const w = Math.max(10, ...result.queues.map((q) => q.name.length));
      console.log(`  ${pad('queue', w)}  ${pad('waiting', 8)}${pad('active', 8)}${pad('completed', 11)}failed`);
      for (const q of result.queues as ProbeQueueCounts[]) {
        console.log(
          `  ${pad(q.name, w)}  ${pad(String(q.waiting), 8)}${pad(String(q.active), 8)}${pad(String(q.completed), 11)}${String(q.failed)}`,
        );
      }
      console.log();
      return;
    }
    // unreachable / skipped: a warning, never a failure
    console.log();
    console.log(`  ${amber('⚠')} ${result.message ?? 'Redis not reachable — static analysis only.'}`);
    console.log(`  ${dim('(normal in this sandbox — the static report above is unaffected; exit code stays 0)')}`);
    console.log();
  });

program
  .command('baseline [dir]')
  .description('write the current finding ids as a {"ids":[...]} baseline file')
  .option('--out <file>', 'baseline output path (default .queuelens-baseline.json)')
  .action(async (dir: string = '.', opts: { out?: string }) => {
    const report = await loadReport(dir);
    const outFile = path.resolve(opts.out ?? '.queuelens-baseline.json');
    const ids = report.findings.map((f) => f.id).sort();
    fs.writeFileSync(outFile, `${JSON.stringify({ ids }, null, 2)}\n`);
    console.log(green(`✓ baseline with ${ids.length} finding id(s) written to ${outFile}`));
  });

program.addHelpText(
  'after',
  `
Examples:
  $ queuelens scan .
  $ queuelens scan fixtures/demo-worker --json --out report.json
  $ queuelens audit . --max-severity medium --baseline .queuelens-baseline.json
  $ queuelens graph fixtures/demo-worker --mermaid > topology.mmd
  $ queuelens explain emails fixtures/demo-worker
  $ queuelens probe --redis redis://localhost:6379
  $ queuelens baseline . --out /tmp/ql-baseline.json

Exit codes:  0 ok ·  1 findings / audit violations / unknown queue  ·  2 bad directory or usage
`,
);

program.parseAsync(process.argv).catch((err: unknown) => {
  if (err instanceof StopError) return;
  console.error(red(`✗ ${err instanceof Error ? err.message : String(err)}`));
  process.exitCode = 2;
});
