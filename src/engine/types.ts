/** Core data model for QueueLens — shared by the engine, CLI and server. */

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type NodeKind = 'queue' | 'exchange' | 'publisher' | 'worker';
export type EdgeKind = 'publish' | 'consume';

export interface QLNode {
  id: string;
  kind: NodeKind;
  name: string;
  file?: string;
  line?: number;
}

export interface PublishOptions {
  [key: string]: unknown;
  retries?: number;
  backoff?: boolean;
  repeat?: string;
}

export interface Edge {
  from: string;
  to: string;
  kind: EdgeKind;
  jobName?: string;
  file: string;
  line: number;
  options?: PublishOptions & Record<string, unknown>;
}

export interface Repeatable {
  queue: string;
  jobName: string;
  pattern: string;
  file: string;
  line: number;
}

export interface Finding {
  id: string;
  code: string;
  severity: Severity;
  title: string;
  message: string;
  fix: string;
  file?: string;
  line?: number;
}

export interface QueueLensReport {
  meta: { tool: string; version: string; generatedAt: string; dir: string; filesScanned: number };
  nodes: QLNode[];
  edges: Edge[];
  repeatables: Repeatable[];
  findings: Finding[];
  mermaid: string;
  stats: {
    queues: number;
    workers: number;
    publishers: number;
    exchanges: number;
    findingsBySeverity: Record<Severity, number>;
  };
}

/* ---------- intermediate scan model (regex-scanner output, pre-graph) ---------- */

export interface QueueDef {
  name: string;
  file: string;
  line: number;
  source: 'bullmq' | 'amqp';
}

export interface ExchangeDef {
  name: string;
  type?: string;
  file: string;
  line: number;
}

export interface WorkerDef {
  queue: string;
  file: string;
  line: number;
  source: 'bullmq' | 'amqp';
  hasFailureHandler: boolean;
  processorBody?: string;
  varName?: string;
}

export interface PublishRecord {
  target: string;
  targetType: 'queue' | 'exchange';
  jobName?: string;
  file: string;
  line: number;
  options?: PublishOptions;
  repeatable: boolean;
}

export interface BindingDef {
  queue: string;
  exchange: string;
  file: string;
  line: number;
}

export interface ScanModel {
  queues: QueueDef[];
  exchanges: ExchangeDef[];
  workers: WorkerDef[];
  publishes: PublishRecord[];
  bindings: BindingDef[];
  repeatables: Repeatable[];
}

export interface ExplainResult {
  queue: string;
  kind: 'queue' | 'exchange';
  declaredAt: { file: string; line: number } | null;
  publishers: Array<{ file: string; line: number; jobName: string | null; options: PublishOptions | null }>;
  consumers: Array<{ worker: string; file: string; line: number }>;
  repeatables: Repeatable[];
  findings: Finding[];
}

export interface ProbeQueueCounts {
  name: string;
  waiting: number;
  active: number;
  completed: number;
  failed: number;
}

export interface ProbeResult {
  status: 'ok' | 'unreachable' | 'skipped';
  queues?: ProbeQueueCounts[];
  message?: string;
}

export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

export function emptyFindingsBySeverity(): Record<Severity, number> {
  return { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
}

export function emptyModel(): ScanModel {
  return { queues: [], exchanges: [], workers: [], publishes: [], bindings: [], repeatables: [] };
}
