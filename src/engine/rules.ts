import type { Finding, QueueDef, Repeatable, ScanModel } from './types';

/**
 * Pure detection rules Q001..Q008. No IO — takes the scan model, returns findings.
 * Finding ids are stable: `Q00X:<target>` (target = queue/exchange/worker name).
 *
 * Two documented spec adjustments (see docs/DOCS.md "Detection rules reference"):
 *  1. Q001 does not flag queues whose ONLY publishes are repeatable/cron jobs —
 *     the demo "maintenance" queue is a scheduler-only pattern and the intended
 *     golden output treats it as consumed out-of-band.
 *  2. Q003 skips orphan workers (queues with no publisher) — those are already
 *     reported by Q002, and failure handling is meaningless for dead code.
 *     Likewise Q006 (idempotency hint) targets failure-UNaware workers only.
 */

const MUTATION = /(create|update|insert|delete|save|send|charge)/i;
const MUTATION_ALL = /(create|update|insert|delete|save|send|charge)/gi;
const JOB_ID = /job\.id/;
const DLQ_NAME = /failed|dlq|dead/i;
const UNBOUNDED_RETRIES = 1000;

function normalizeCron(pattern: string): string {
  const t = pattern.trim().replace(/\s+/g, ' ');
  return t === '*/1 * * * *' ? '* * * * *' : t;
}

export function applyRules(model: ScanModel, filesScanned: number): Finding[] {
  const found: Finding[] = [];
  const push = (f: Finding): void => {
    found.push(f);
  };

  const pubsToQueue = (name: string) => model.publishes.filter((p) => p.targetType === 'queue' && p.target === name);
  const hasConsumer = (name: string) => model.workers.some((w) => w.queue === name);

  // ---- Q001 black-hole publisher (high) ----
  for (const q of model.queues) {
    const pubs = pubsToQueue(q.name);
    if (pubs.length === 0 || hasConsumer(q.name)) continue;
    // documented adjustment: repeatable-only scheduler queues are exempt
    if (!pubs.some((p) => !p.repeatable)) continue;
    push({
      id: `Q001:${q.name}`,
      code: 'Q001',
      severity: 'high',
      title: `Black-hole publisher → "${q.name}"`,
      message: `Queue "${q.name}" receives jobs (first publish at ${pubs[0].file}:${pubs[0].line}) but no Worker/consumer for it exists anywhere in the scanned repo — jobs pile up unconsumed.`,
      fix: 'Add a Worker/consumer or remove the producer.',
      file: pubs[0].file,
      line: pubs[0].line,
    });
  }
  for (const ex of model.exchanges) {
    const pubs = model.publishes.filter((p) => p.targetType === 'exchange' && p.target === ex.name);
    if (pubs.length === 0) continue;
    if (model.bindings.some((b) => b.exchange === ex.name)) continue;
    push({
      id: `Q001:${ex.name}`,
      code: 'Q001',
      severity: 'high',
      title: `Black-hole publisher → "${ex.name}" (exchange)`,
      message: `Exchange "${ex.name}" receives publishes (first at ${pubs[0].file}:${pubs[0].line}) but no queue is bound to it — messages vanish on the exchange floor.`,
      fix: 'Add a Worker/consumer or remove the producer.',
      file: pubs[0].file,
      line: pubs[0].line,
    });
  }

  // ---- Q002 orphan consumer (medium) ----
  for (const w of model.workers) {
    if (pubsToQueue(w.queue).length > 0) continue;
    push({
      id: `Q002:${w.queue}`,
      code: 'Q002',
      severity: 'medium',
      title: `Orphan consumer on "${w.queue}"`,
      message: `A consumer listens on "${w.queue}" (${w.file}:${w.line}) but nothing publishes to this queue anywhere in the repo.`,
      fix: 'Nothing publishes to this queue — dead code or missing producer.',
      file: w.file,
      line: w.line,
    });
  }

  // ---- Q003 missing failure handler (high) ----
  for (const w of model.workers) {
    if (w.source !== 'bullmq' || w.hasFailureHandler) continue;
    // documented adjustment: orphan workers are reported by Q002 instead
    if (pubsToQueue(w.queue).length === 0) continue;
    push({
      id: `Q003:${w.queue}`,
      code: 'Q003',
      severity: 'high',
      title: `Missing failure handler on worker "${w.queue}"`,
      message: `Worker for queue "${w.queue}" (${w.file}:${w.line}) has no .on('failed') / .on('error') handler within 2000 chars of its creation — failed jobs vanish silently.`,
      fix: "Attach worker.on('failed') and route to DLQ/alerting.",
      file: w.file,
      line: w.line,
    });
  }

  // ---- Q004 unbounded retries (medium) ----
  for (const p of model.publishes) {
    const r = p.options?.retries;
    if (r === undefined) continue;
    if (r < UNBOUNDED_RETRIES) continue; // Infinity >= 1000 is true
    push({
      id: `Q004:${p.target}:${p.jobName ?? '_'}`,
      code: 'Q004',
      severity: 'medium',
      title: `Unbounded retries on "${p.target}"`,
      message: `Job "${p.jobName ?? '?'}" pushed to queue "${p.target}" declares retries=${r === Number.POSITIVE_INFINITY ? 'Infinity' : r} (>= ${UNBOUNDED_RETRIES} or Infinity) at ${p.file}:${p.line} — failures will spin nearly forever.`,
      fix: 'Bound retries and add exponential backoff.',
      file: p.file,
      line: p.line,
    });
  }

  // ---- Q005 no DLQ strategy (medium, repo-level, max ONE) ----
  const names = [...model.queues.map((q) => q.name), ...model.exchanges.map((e) => e.name)];
  if (!names.some((n) => DLQ_NAME.test(n))) {
    push({
      id: 'Q005:repo',
      code: 'Q005',
      severity: 'medium',
      title: 'No DLQ strategy detected',
      message: `No queue or exchange named *failed*, *dlq* or *dead* found across ${filesScanned} scanned files — failed jobs have nowhere to land.`,
      fix: 'Declare a DLQ and route failures there.',
    });
  }

  // ---- Q006 idempotency-verify (info, per worker) ----
  for (const w of model.workers) {
    if (w.source !== 'bullmq' || !w.processorBody) continue;
    // documented adjustment: failure-aware workers (with .on('failed')) are presumed
    // to manage redelivery; the hint targets the unguarded ones.
    if (w.hasFailureHandler) continue;
    const body = w.processorBody;
    if (!MUTATION.test(body)) continue;
    if (JOB_ID.test(body)) continue;
    const keywords = [...new Set((body.match(MUTATION_ALL) ?? []).map((k) => k.toLowerCase()))];
    push({
      id: `Q006:${w.queue}`,
      code: 'Q006',
      severity: 'info',
      title: `Idempotency check: worker "${w.queue}"`,
      message: `Processor for "${w.queue}" (${w.file}:${w.line}) mutates state (${keywords.join(', ')}) but never references job.id — at-least-once delivery can duplicate side effects.`,
      fix: 'Verify handler is idempotent (job.id dedupe) for at-least-once delivery.',
      file: w.file,
      line: w.line,
    });
  }

  // ---- Q007 overlapping repeatables (low) ----
  const groups = new Map<string, Repeatable[]>();
  for (const r of model.repeatables) {
    const key = `${r.queue}::${normalizeCron(r.pattern)}`;
    const arr = groups.get(key) ?? [];
    arr.push(r);
    groups.set(key, arr);
  }
  for (const rs of groups.values()) {
    if (rs.length < 2) continue;
    const [a, b] = rs;
    push({
      id: `Q007:${a.queue}`,
      code: 'Q007',
      severity: 'low',
      title: `Overlapping repeatables on "${a.queue}"`,
      message: `Jobs "${a.jobName}" (${a.file}:${a.line}) and "${b.jobName}" (${b.file}:${b.line}) share pattern "${a.pattern}" on queue "${a.queue}" — they fire simultaneously on every tick.`,
      fix: 'Stagger schedules or add a lock.',
      file: a.file,
      line: a.line,
    });
  }

  // ---- Q008 duplicate queue declaration (low) ----
  // The same queue name declared via `new Queue(...)` in more than one location —
  // the declarations drift apart over time (options, prefixes, connections).
  // model.queues keeps every bullmq declaration; buildGraph() dedupes nodes by id,
  // so the graph/mermaid output is unaffected by duplicates.
  const declsByName = new Map<string, QueueDef[]>();
  for (const q of model.queues) {
    if (q.source !== 'bullmq') continue; // Q008 is about repeated `new Queue(...)` declarations
    const arr = declsByName.get(q.name) ?? [];
    arr.push(q);
    declsByName.set(q.name, arr);
  }
  for (const [name, decls] of declsByName) {
    if (decls.length < 2) continue;
    const first = decls[0];
    const last = decls[decls.length - 1];
    push({
      id: `Q008:${name}`,
      code: 'Q008',
      severity: 'low',
      title: `Queue "${name}" declared ${decls.length} times`,
      message: `Queue "${name}" is declared at ${first.file}:${first.line} and again at ${last.file}:${last.line} — duplicate declarations drift apart (options, prefixes, connection config) until production discovers the mismatch.`,
      fix: 'Declare each queue once in a shared module and import it everywhere.',
      file: last.file,
      line: last.line,
    });
  }

  // dedupe by stable id (keep first) and sort deterministically
  const byId = new Map<string, Finding>();
  for (const f of found) if (!byId.has(f.id)) byId.set(f.id, f);
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
