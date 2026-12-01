import fs from 'node:fs';
import path from 'node:path';
import { walk } from './walk';
import { collectQueueVars, scanBullmq } from './scan/bullmq';
import { scanAmqp } from './scan/amqp';
import { buildGraph, toMermaid } from './graph';
import { applyRules } from './rules';
import { emptyFindingsBySeverity, emptyModel } from './types';
import type { ExplainResult, QueueLensReport, ScanModel } from './types';

export const VERSION = '0.1.0';

/** scan(dir) -> full QueueLensReport (topology + findings + mermaid + stats). */
export async function scan(dir: string): Promise<QueueLensReport> {
  const root = path.resolve(dir);
  if (!fs.existsSync(root)) throw new Error(`directory not found: ${root}`);
  if (!fs.statSync(root).isDirectory()) throw new Error(`not a directory: ${root}`);

  const files = walk(root);
  const texts = new Map<string, string>();
  for (const rel of files) {
    try {
      texts.set(rel, fs.readFileSync(path.join(root, rel), 'utf8'));
    } catch {
      continue;
    }
  }

  // pass 1: scan-wide `const x = new Queue('name')` var map (queues may be
  // declared in one file and published to from another)
  const varMap = new Map<string, string>();
  for (const rel of files) {
    const text = texts.get(rel);
    if (text !== undefined) collectQueueVars(text, varMap);
  }

  // pass 2: registers queues/workers and resolves publishes via the var map
  const model: ScanModel = emptyModel();
  for (const rel of files) {
    const text = texts.get(rel);
    if (text === undefined) continue;
    scanBullmq(rel, text, model, varMap);
    scanAmqp(rel, text, model);
  }

  const { nodes, edges } = buildGraph(model);
  const findings = applyRules(model, files.length);
  const mermaid = toMermaid(nodes, edges);

  const bySeverity = emptyFindingsBySeverity();
  for (const f of findings) bySeverity[f.severity] += 1;

  const repeatables = [...model.repeatables].sort((a, b) =>
    `${a.queue}|${a.pattern}|${a.file}`.localeCompare(`${b.queue}|${b.pattern}|${b.file}`),
  );

  return {
    meta: {
      tool: 'queuelens',
      version: VERSION,
      generatedAt: new Date().toISOString(),
      dir: root,
      filesScanned: files.length,
    },
    nodes,
    edges,
    repeatables,
    findings,
    mermaid,
    stats: {
      queues: nodes.filter((n) => n.kind === 'queue').length,
      workers: nodes.filter((n) => n.kind === 'worker').length,
      publishers: nodes.filter((n) => n.kind === 'publisher').length,
      exchanges: nodes.filter((n) => n.kind === 'exchange').length,
      findingsBySeverity: bySeverity,
    },
  };
}

/** Deep-dive on a single queue (or exchange). Returns null when unknown. */
export function explainQueue(report: QueueLensReport, name: string): ExplainResult | null {
  const node = report.nodes.find((n) => (n.kind === 'queue' || n.kind === 'exchange') && n.name === name);
  if (!node) return null;

  const publishers = report.edges
    .filter((e) => e.kind === 'publish' && e.to === node.id)
    .map((e) => ({ file: e.file, line: e.line, jobName: e.jobName ?? null, options: e.options ?? null }));
  const consumers = report.edges
    .filter((e) => e.kind === 'consume' && e.from === node.id)
    .map((e) => ({ worker: e.to.replace(/^worker:/, ''), file: e.file, line: e.line }));
  const repeatables = report.repeatables.filter((r) => r.queue === name);
  const findings = report.findings.filter((f) => (f.id.split(':')[1] ?? '') === name);

  return {
    queue: node.name,
    kind: node.kind === 'exchange' ? 'exchange' : 'queue',
    declaredAt: node.file ? { file: node.file, line: node.line ?? 0 } : null,
    publishers,
    consumers,
    repeatables,
    findings,
  };
}
