import type { Edge, QLNode, ScanModel } from './types';

/**
 * Builds the publish<->consume topology graph from the scan model.
 * Nodes and edges are deduplicated and sorted deterministically so that
 * identical input always yields byte-identical reports and mermaid output.
 */

export function buildGraph(model: ScanModel): { nodes: QLNode[]; edges: Edge[] } {
  const byId = new Map<string, QLNode>();
  const add = (n: QLNode): void => {
    if (!byId.has(n.id)) byId.set(n.id, n);
  };

  for (const q of model.queues) add({ id: `queue:${q.name}`, kind: 'queue', name: q.name, file: q.file, line: q.line });
  for (const e of model.exchanges) add({ id: `exchange:${e.name}`, kind: 'exchange', name: e.name, file: e.file, line: e.line });
  for (const w of model.workers) add({ id: `worker:${w.queue}`, kind: 'worker', name: w.queue, file: w.file, line: w.line });
  for (const f of [...new Set(model.publishes.map((p) => p.file))].sort()) {
    add({ id: `publisher:${f}`, kind: 'publisher', name: f, file: f });
  }

  const edges: Edge[] = [];
  for (const p of model.publishes) {
    edges.push({
      from: `publisher:${p.file}`,
      to: `${p.targetType}:${p.target}`,
      kind: 'publish',
      jobName: p.jobName,
      file: p.file,
      line: p.line,
      options: p.options,
    });
  }
  for (const b of model.bindings) {
    edges.push({
      from: `exchange:${b.exchange}`,
      to: `queue:${b.queue}`,
      kind: 'publish',
      file: b.file,
      line: b.line,
      options: { binding: true },
    });
  }
  for (const w of model.workers) {
    edges.push({ from: `queue:${w.queue}`, to: `worker:${w.queue}`, kind: 'consume', file: w.file, line: w.line });
  }

  const nodes = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  edges.sort((a, b) => edgeKey(a).localeCompare(edgeKey(b)));
  return { nodes, edges };
}

function edgeKey(e: Edge): string {
  return `${e.from}|${e.to}|${e.kind}|${e.file}|${String(e.line).padStart(6, '0')}|${e.jobName ?? ''}`;
}

/**
 * Mermaid export: flowchart LR — queues as cylinders [("name")], workers as
 * hexagons {{name}}, publishers as plain boxes labelled with the source file,
 * exchanges as subroutine boxes. Edge labels carry the jobName.
 */
export function toMermaid(nodes: QLNode[], edges: Edge[]): string {
  const safe = (s: string): string => s.replace(/[^A-Za-z0-9_]/g, '_');
  const mid = new Map<string, string>();
  const lines: string[] = ['flowchart LR'];

  for (const n of nodes) {
    const prefix = n.kind === 'queue' ? 'q' : n.kind === 'exchange' ? 'e' : n.kind === 'worker' ? 'w' : 'p';
    const id = `${prefix}_${safe(n.name)}`;
    mid.set(n.id, id);
    const label = n.name.replace(/"/g, '');
    if (n.kind === 'queue') lines.push(`    ${id}[("${label}")]`);
    else if (n.kind === 'worker') lines.push(`    ${id}{{"${label}"}}`);
    else if (n.kind === 'exchange') lines.push(`    ${id}[["${label}"]]`);
    else lines.push(`    ${id}["${label}"]`);
  }

  for (const e of edges) {
    const from = mid.get(e.from);
    const to = mid.get(e.to);
    if (!from || !to) continue;
    const label = e.jobName ? `|"${e.jobName.replace(/"/g, '')}"|` : '';
    lines.push(`    ${from} -->${label} ${to}`);
  }

  return lines.join('\n');
}
