# QueueLens — the queue topology contract for your repository

> Every BullMQ / RabbitMQ publish, consume, and bind in your code — reconciled into one topology graph, one severity-scored report, one CI gate, one web UI. Optional Redis depth probe. Not a runtime APM.

## 1. What is QueueLens?

QueueLens is a standalone, open-source **static queue topology auditor** for TypeScript/JavaScript codebases that use **BullMQ** (Redis) or **RabbitMQ** (amqplib). It walks the repo with deterministic regex heuristics, rebuilds the publish ⇄ consume graph, and flags **topology rot**:

- black-hole publishers (Q001),
- orphan consumers (Q002),
- workers without failure handlers (Q003),
- unbounded retries (Q004),
- missing DLQ strategy (Q005),
- non-idempotent processors (Q006),
- overlapping repeatable crons (Q007),
- duplicate BullMQ queue declarations (Q008).

It ships as a CLI (`queuelens scan | audit | graph | explain | probe | baseline`) and a small Express web UI with full CLI ⇄ UI parity. An **optional Redis probe** reads BullMQ waiting/active/completed/failed counters when Redis is reachable — aggregate depths only, never per-job payloads.

## 2. The problem

Queues are load-bearing infrastructure with no schema and no compiler. Publishes and consumers live in different files, written months apart:

| Failure mode | Typical symptom |
| --- | --- |
| Publish with no consumer | Jobs pile forever — silent data loss or disk blow-up |
| Consumer with no publish | Dead workers wasting Redis connections |
| Worker without `.on('failed')` | Poison jobs stall the queue; nobody pages |
| `retries: Infinity` | Retry storms under partial outages |
| No DLQ / failed queue anywhere | Failed jobs have nowhere honest to go |
| Processor mutates without `job.id` | Duplicate delivery double-charges / double-writes |
| Two repeatables, same cron | Accidental thundering herd on one queue |
| Same queue `new Queue` in many files | Drifted options, split-brain topology |

Code review catches none of this reliably. QueueLens makes the topology visible in one Mermaid graph and testable in one gate.

## 3. Features — CLI ⇄ UI

| Feature | CLI | Web UI |
| --- | --- | --- |
| Topology + findings | `scan` | Topology + Findings tabs |
| Mermaid / graph JSON | `graph` | Topology tab mermaid export |
| Queue deep-dive | `explain <name>` | Explain tab |
| Optional Redis depths | `probe` | Probe tab |
| CI audit gate + baselines | `audit` / `baseline` | — (gate belongs in CI) |
| JSON report | `scan --json` / `--out` | `GET /api/report` · export buttons |
| Full documentation | — | Docs tab (`GET /api/docs`) |
| Analyze any project | `scan /path/to/project` | **Scan a project** card + `POST /api/scan` |
| Scan history | re-run per target | Recent scans (`GET /api/history`) |
| Report export | `scan --out` | `⬇ JSON` / `⬇ MD` (`GET /api/export`) |

## 4. Architecture

```
queuelens/
├── bin/…                  # CLI launcher
├── src/
│   ├── cli/index.ts       # Commander: scan / audit / graph / explain / probe / baseline
│   ├── server/index.ts    # Express: /api/* + static UI (default port 3103)
│   ├── ui/                # vanilla SPA: Topology · Findings · Explain · Probe · Docs
│   ├── md.ts              # dependency-free Markdown → HTML (Docs tab)
│   ├── demo-gate.ts       # golden demo verifier
│   └── engine/
│       ├── walk / extract # BullMQ + amqp heuristics
│       ├── rules.ts       # Q001–Q008
│       ├── graph / mermaid
│       ├── explain.ts
│       ├── probe.ts       # optional Redis depths
│       └── types.ts
├── fixtures/demo-worker/  # planted topology bugs (golden demo)
└── docs/DOCS.md           # this file
```

Data flow:

```
 ┌────────────── sources ──────────────┐
 │ .ts/.tsx/.js/.jsx/.mjs/.cjs (≤1MB)  │
 └────────────────┬────────────────────┘
                  ▼
     BullMQ + amqp extractors (deterministic walk)
                  ▼
     Graph {nodes, edges, repeatables, mermaid}
                  ▼
     rules.ts — Q001–Q008 + stable finding ids
                  ▼
        QueueLensReport { meta, findings, stats, … }
                  ▼
     ┌────────────┴────────────┐
     ▼                         ▼
 CLI (tables / JSON / gate)   Express → web UI
          (optional) Redis probe → depth counts
```

## 5. Quickstart (30 seconds)

```bash
npm install                                      # or: bun install
npm run cli -- scan fixtures/demo-worker         # human-readable report
npm run cli -- scan fixtures/demo-worker --json  # machine-readable
npm run demo                                     # golden gate — exit 1 on mismatch
PORT=3103 npm run dev                            # UI at http://localhost:3103
```

The bundled fixture is deliberately broken: **11 findings** (Q001–Q007; Q008 not planted). `npm run demo` must keep that golden set green.

## 6. CLI reference

All commands accept `[dir]` (default `.`). Exit codes: **0** ok · **1** findings / audit / unknown queue · **2** usage error.

| Command | Flags | What it does |
| --- | --- | --- |
| `queuelens scan [dir]` | `--json`, `--out <file>` | Topology + findings summary (or full JSON) |
| `queuelens audit [dir]` | `--max-severity <level>` (default `high`), `--baseline <file>` | Exit 1 if any finding ≥ max survives the baseline |
| `queuelens graph [dir]` | `--mermaid` (default), `--json` | Mermaid flowchart or `{nodes, edges, mermaid}` |
| `queuelens explain <queueName> [dir]` | — | Publishers, consumers, repeatables, related findings |
| `queuelens probe [dir]` | `--redis <url>` | Live BullMQ depth counts; unreachable Redis → warning, exit 0 |
| `queuelens baseline [dir]` | `--out <file>` | Write `{ids:[…]}` (default `.queuelens-baseline.json`) |

Severity order: `critical > high > medium > low > info`.

A baseline is plain JSON — `{"ids":["Q001:analytics",…]}`. Commit one and the gate only fails on *new* topology drift.

Paths: package-rooted via `import.meta.url` where applicable; absolute `[dir]` audits external repositories.

## 7. HTTP API (default port 3103)

| Method | Path | Response |
| --- | --- | --- |
| GET | `/api/health` | `{ok, name, version, uptimeSec}` |
| GET | `/api/report` | Full report (meta, nodes, edges, repeatables, findings, mermaid, stats) |
| POST | `/api/scan` | `{"path": "/any/project"}` audits any folder; omit `path` to rescan the demo fixture |
| POST | `/api/scan/reset` | Restore the bundled demo fixture |
| GET | `/api/history` | Last 8 scans (`{entries:[{id,at,target,summary,report}]}`) |
| GET | `/api/export?format=json\|md` | Download current report as attachment |
| GET | `/api/graph` | `{nodes, edges, mermaid}` |
| GET | `/api/explain/:queue` | Deep-dive (404 JSON if unknown) |
| POST | `/api/probe` | `{redisUrl?}` → `{status: ok\|unreachable\|skipped, queues?, message?}` — never throws |
| GET | `/api/docs` | `{markdown, html}` — this document |
| GET | `/` | Vanilla SPA (port injected) |
| * | unknown `/api/*` | JSON 404 |

HTML/API responses use `Cache-Control: no-store`. Port from `PORT` (default **3103**).

## 8. Web UI guide

Five tabs, vanilla JS, no build step, no CDN:

- **Topology** — stats, Mermaid graph, **Scan a project** card, recent scans, JSON/MD export, Re-scan / Demo fixture.
- **Findings** — severity-filterable finding cards with stable ids and fix hints.
- **Explain** — pick a queue/exchange; same payload as `queuelens explain`.
- **Probe** — Redis URL + live depth table (unreachable is normal).
- **Docs** — this file via `/api/docs`.

## 9. CLI ⇄ UI parity

| Data | CLI | UI | Same source |
| --- | --- | --- | --- |
| Full report | `scan` | Topology + Findings | `scan()` |
| Mermaid | `graph` | Topology | `report.mermaid` |
| Explain | `explain` | Explain tab | `explainQueue()` |
| Probe | `probe` | Probe tab | `probe()` |
| Docs | `docs/DOCS.md` | Docs tab | `/api/docs` |

## 10. How scanning works

- **Walk**: `.ts .tsx .js .jsx .mjs .cjs`; skips `node_modules .git dist build .next coverage`; skips files > 1 MB; sorted deterministic order.
- **BullMQ**: `new Queue('name')`, scan-wide `const x = new Queue(...)` map, `x.add(...)` with textual `retries` / `backoff` / `repeat`, `new Worker` + `.on('failed'|'error')` within 2000 chars, brace-counted processors for mutation keywords + `job.id`.
- **amqp**: `assertExchange`, `assertQueue`, `publish`, `sendToQueue`, `consume`, `bindQueue`.
- **Graph**: sorted nodes/edges; Mermaid `flowchart LR` (queues `[(name)]`, workers `{{name}}`, publishers `[file]`, exchanges as subroutine boxes).

## 11. Findings reference

| Code | Severity | Subject | Trigger |
| --- | --- | --- | --- |
| Q001 | high | queue / exchange | Publishes exist but no consumer/binding (black hole) |
| Q002 | medium | queue | Consumer listens; nothing publishes (orphan) |
| Q003 | high | worker | No `.on('failed')`/`.on('error')` within 2000 chars |
| Q004 | medium | job | `retries: Infinity` or `retries >= 1000` |
| Q005 | medium | repo | No queue/exchange named `*failed*`/`*dlq*`/`*dead*` (max one) |
| Q006 | info | worker | Processor mutates state and never references `job.id` |
| Q007 | low | queue | Two repeatables on the same queue share an identical cron |
| Q008 | low | queue | Same BullMQ queue name via `new Queue(...)` in more than one file |

Stable ids (`Q001:analytics`, `Q004:images:resize`, `Q005:repo`, `Q008:emails`, …) are what baselines pin.

### Documented rule adjustments

1. **Q001 exempts repeatable-only queues** (scheduler-feed pattern) — pathology surfaces via Q007 instead.
2. **Q003/Q006 skip orphan workers (Q002)** and focus failure/idempotency hints on live, unguarded workers.

## 12. How it helps engineers — three concrete scenarios

### Scenario A — onboarding

A new teammate ships a `analytics.add(...)` publish. Nothing consumes it. `queuelens scan` raises **Q001**. Ten seconds to wire a worker or delete the dead publish.

### Scenario B — CI gate

```yaml
- run: npm run cli -- audit . --max-severity high
```

First run fails on known debt → `baseline` once → commit `.queuelens-baseline.json` → gate only fails on **new** high+ findings.

### Scenario C — explain before delete

`queuelens explain emails` lists every publisher (file:line, job names, options), consumers, and related findings before you rename or remove a queue.

## 13. Scan any project from the UI

Topology → **Scan a project**: absolute or package-relative path → same engine as `queuelens scan /path`. **Demo fixture** restores the planted topology. Probe then uses the freshly discovered queue names.

- API: `POST /api/scan` `{"path":"…"}` · `POST /api/scan/reset`
- CLI: `queuelens scan /path/to/project`

## 14. Limitations & roadmap

**Known limitations**

- **Static only** — no poison-job detection, no live payload inspection, no tracing. Probe = aggregate BullMQ counts.
- Regex heuristics, not a type checker: `new Queue(variable)`, factories, re-exports, string-built names are invisible.
- Failure-handler / processor windows are character-bounded (2000 / 4000).
- Cross-file publish resolution needs `const x = new Queue('name')` bindings.

**Roadmap themes:** AST-assisted extraction, richer amqp binding inference, per-service matrices in monorepos.

## 15. FAQ

**Why regex instead of an AST?** Zero deps, fast deterministic scans, stable ids. Dynamic names are the documented trade-off.

**Does unreachable Redis fail the tool?** No. Probe warns and exits 0; static analysis is unaffected.

**Does the web server only audit the fixture?** No. Boot uses the demo for a self-contained UI; **Scan a project** / `POST /api/scan {"path"}` audits any folder.

**Golden demo count?** **11** findings (Q001–Q007). Changing the engine means updating the fixture + demo gate together.

## 16. Contributing

```bash
npm install
npm run typecheck
npm run demo          # must exit 0
```

`fixtures/demo-worker` is the golden test. Engine changes → update fixture + `demo-gate` + this DOCS file together.

## 17. License

MIT © Anik Paul — see `LICENSE`.

## Pro features

### Scan history

In-memory ring buffer (last 8). Topology **Recent scans** reopens full reports. API: `GET /api/history`.

### Report export

- `⬇ JSON` → full report · `⬇ MD` → stats + findings + mermaid  
- API: `GET /api/export?format=json|md` · CLI: `scan --out report.json`
