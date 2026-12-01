import type { PublishOptions, PublishRecord, Repeatable, ScanModel, WorkerDef } from '../types';

/**
 * Regex heuristics for BullMQ patterns:
 *   queue declarations   new Queue('name', ...)
 *   variable -> queue    const x = new Queue('name', ...)   (scan-wide var map, see collectQueueVars)
 *   publishes            x.add('jobName', payload, { retries, backoff, repeat })
 *   workers              new Worker('name', processor) + .on('failed'|'error') within 2000 chars
 *
 * Scanning is TWO-PASS across the whole repo:
 *   pass 1 (collectQueueVars) gathers every `const x = new Queue(...)` binding,
 *   pass 2 (scanBullmq) resolves `x.add(...)` publishes against that shared map.
 * This is what lets a repo declare queues in queues.ts and publish to them from
 * producers.ts — alphabetical file order alone would miss the publishes.
 */

const QUEUE_DECL = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+Queue\s*\(\s*['"`]([A-Za-z0-9_:-]+)['"`]/g;
const QUEUE_BARE = /new\s+Queue\s*\(\s*['"`]([A-Za-z0-9_:-]+)['"`]/g;
const WORKER_DECL = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+Worker\s*\(\s*['"`]([A-Za-z0-9_:-]+)['"`]/g;
const WORKER_BARE = /new\s+Worker\s*\(\s*['"`]([A-Za-z0-9_:-]+)['"`]/g;

const FAILURE_HANDLER = /\.on\s*\(\s*['"](failed|error)['"]/;
const RETRIES = /retries\s*:\s*(Infinity|\d+)/;
const BACKOFF = /backoff\s*:/;
const REPEAT = /repeat\s*:\s*\{\s*(?:pattern|cron)\s*:\s*['"`]([^'"`]+)['"`]/;
const JOB_NAME = /^\s*['"`]([^'"`]+)['"`]/;

export function lineAt(text: string, idx: number): number {
  let line = 1;
  const limit = Math.min(idx, text.length);
  for (let i = 0; i < limit; i++) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Extracts the balanced bracket group whose opening bracket sits at `openIdx`,
 * skipping string literals, template literals and comments.
 */
export function extractBalanced(text: string, openIdx: number): string {
  const open = text[openIdx];
  const close = open === '(' ? ')' : open === '{' ? '}' : ']';
  let depth = 0;
  let inStr: string | null = null;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    if (ch === open) {
      depth += 1;
    } else if (ch === close) {
      depth -= 1;
      if (depth === 0) return text.slice(openIdx + 1, i);
    }
  }
  return text.slice(openIdx + 1);
}

/** Pass 1 — collect `const x = new Queue('name')` bindings into the scan-wide var map. */
export function collectQueueVars(text: string, varMap: Map<string, string>): void {
  for (const m of text.matchAll(QUEUE_DECL)) varMap.set(m[1], m[2]);
}

/** Pass 2 — register queues/workers and resolve publishes against the shared var map. */
export function scanBullmq(file: string, text: string, model: ScanModel, varMap: Map<string, string>): void {
  const declIdx = new Set<number>();

  for (const m of text.matchAll(QUEUE_DECL)) {
    declIdx.add(m.index! + m[0].indexOf('new'));
    // NOTE: duplicates are INTENTIONALLY kept — rule Q008 flags duplicate
    // declarations; buildGraph() dedupes nodes by id so the graph is unaffected.
    model.queues.push({ name: m[2], file, line: lineAt(text, m.index!), source: 'bullmq' });
  }
  for (const m of text.matchAll(QUEUE_BARE)) {
    if (declIdx.has(m.index!)) continue;
    model.queues.push({ name: m[1], file, line: lineAt(text, m.index!), source: 'bullmq' });
  }

  // publishes: `queueVar.add('jobName', payload, opts)` for known queue vars (scan-wide var map)
  for (const [varName, queueName] of varMap) {
    const addRe = new RegExp(`\\b${varName}\\.add\\s*\\(`, 'g');
    for (const m of text.matchAll(addRe)) {
      const openIdx = m.index! + m[0].length - 1;
      const inner = extractBalanced(text, openIdx);
      const line = lineAt(text, m.index!);
      const jm = JOB_NAME.exec(inner);
      const jobName = jm ? jm[1] : 'unknown';
      const options: PublishOptions = {};
      const rm = RETRIES.exec(inner);
      if (rm) options.retries = rm[1] === 'Infinity' ? Number.POSITIVE_INFINITY : parseInt(rm[1], 10);
      if (BACKOFF.test(inner)) options.backoff = true;
      const pm = REPEAT.exec(inner);
      if (pm) options.repeat = pm[1];
      const record: PublishRecord = {
        target: queueName,
        targetType: 'queue',
        jobName,
        file,
        line,
        options,
        repeatable: Boolean(pm),
      };
      model.publishes.push(record);
      if (pm) {
        const rep: Repeatable = { queue: queueName, jobName, pattern: pm[1], file, line };
        model.repeatables.push(rep);
      }
    }
  }

  // workers (+ failure-handler window + processor body extraction)
  const workerIdx = new Set<number>();
  const raw: Array<{ idx: number; varName?: string; queue: string }> = [];
  for (const m of text.matchAll(WORKER_DECL)) {
    workerIdx.add(m.index! + m[0].indexOf('new'));
    raw.push({ idx: m.index!, varName: m[1], queue: m[2] });
  }
  for (const m of text.matchAll(WORKER_BARE)) {
    if (workerIdx.has(m.index!)) continue;
    raw.push({ idx: m.index!, queue: m[1] });
  }
  for (const w of raw) {
    const window = text.slice(w.idx, w.idx + 2000);
    const worker: WorkerDef = {
      queue: w.queue,
      file,
      line: lineAt(text, w.idx),
      source: 'bullmq',
      hasFailureHandler: FAILURE_HANDLER.test(window),
      processorBody: extractProcessorBody(text, w.idx),
      varName: w.varName,
    };
    model.workers.push(worker);
  }
}

function extractProcessorBody(text: string, workerIdx: number): string | undefined {
  const window = text.slice(workerIdx, workerIdx + 4000);
  const arrow = window.indexOf('=>');
  if (arrow === -1) return undefined;
  const brace = window.indexOf('{', arrow);
  if (brace === -1) return undefined;
  return extractBalanced(window, brace).trim();
}
