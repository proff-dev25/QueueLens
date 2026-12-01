# QueueLens

![License: MIT](https://img.shields.io/badge/license-MIT-10b981)
![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178c6)
![Runtime](https://img.shields.io/badge/runtime-bun%20%7C%20node%2020+-f59e0b)
![Version](https://img.shields.io/badge/version-0.1.0-8b98a9)

**Your queues are load-bearing infrastructure. Audit them like it.**

QueueLens is a **static** queue topology auditor for TypeScript/JavaScript codebases using **BullMQ** (Redis) or **RabbitMQ** (amqplib). It reads your source, reconstructs the publish ⇄ consume topology graph, and flags **topology rot** — black-hole publishers, orphan consumers, missing failure handlers, unbounded retries, missing DLQ strategy, non-idempotent processors, overlapping cron schedules, and duplicate queue declarations.

An **optional Redis probe** (`queuelens probe` / Probe tab) reads BullMQ waiting/active/completed/failed **depth counters** when Redis is reachable. That is not full runtime observability: QueueLens does **not** inspect live job payloads, detect poison messages, or trace failing handlers in production — only what your code declares, plus those optional depth counts.

No Redis required for scanning. No agent. No instrumentation. Just scan.

## 30-second quickstart

```bash
bun install
bun run cli -- scan fixtures/demo-worker          # colored summary
bun run cli -- scan fixtures/demo-worker --json   # full JSON report
bun run cli -- audit fixtures/demo-worker         # CI gate (exit 1 on high findings)
bun run cli -- explain analytics fixtures/demo-worker
bun run cli -- graph fixtures/demo-worker --mermaid
PORT=3103 bun src/server/index.ts                 # web UI + JSON API on :3103
```

## What it detects

The bundled demo (`fixtures/demo-worker`) yields the golden **11 findings**:

| Finding | Severity | Subject |
| --- | --- | --- |
| Q001 black-hole publisher ×3 (analytics, images, logs-ex) | high | publishes with no consumer/binding anywhere |
| Q002 orphan consumer ×2 (billing, audit-trail) | medium | consumers nothing publishes to |
| Q003 missing failure handler ×1 (reports) | high | BullMQ worker without `.on('failed')` |
| Q004 unbounded retries ×1 (images `retries: 999999`) | medium | `Infinity` or ≥ 1000 |
| Q005 no DLQ strategy ×1 (repo-level, max one) | medium | no `*failed*`/`*dlq*`/`*dead*` names |
| Q006 idempotency-verify ×2 (reports, billing) | info | mutating processor, no `job.id` |
| Q007 overlapping repeatables ×1 (maintenance pulse+heartbeat) | low | same queue, identical cron pattern |

Rule **Q008** (duplicate `new Queue(...)` declarations, low) is implemented but not triggered by this fixture — each demo queue is declared once.

Totals: **high 4 · medium 4 · low 1 · info 2**. Two documented rule refinements (see `docs/DOCS.md`): repeatable-only queues are exempt from Q001 (Q007 covers them), and orphan/failure-aware workers are exempt from Q003/Q006 (Q002 covers the former).

| Code | Severity | Trigger (summary) |
| --- | --- | --- |
| Q001 | high | Publishes with no consumer/binding (black hole). |
| Q002 | medium | Consumer with no publisher (orphan). |
| Q003 | high | BullMQ worker without `.on('failed')`/`.on('error')` nearby. |
| Q004 | medium | `retries: Infinity` or `retries >= 1000`. |
| Q005 | medium | No `*failed*`/`*dlq*`/`*dead*` queue/exchange name in repo. |
| Q006 | info | Mutating processor without `job.id` reference. |
| Q007 | low | Two repeatables on one queue share the same cron pattern. |
| Q008 | low | Same BullMQ queue name declared via `new Queue(...)` in multiple files. |

## CLI

| Command | Purpose |
| --- | --- |
| `queuelens scan [dir] [--json] [--out <file>]` | topology + findings summary / full JSON |
| `queuelens audit [dir] [--max-severity <level>] [--baseline <file>]` | CI gate — exit 1 if findings ≥ max (default `high`) |
| `queuelens graph [dir] [--mermaid] [--json]` | mermaid topology (default) or graph JSON |
| `queuelens explain <queueName> [dir]` | publishers, consumers, repeatables, related findings |
| `queuelens probe [--redis <url>]` | live BullMQ depth counts — graceful when Redis is unreachable |
| `queuelens baseline [dir] [--out <file>]` | pin current finding ids as `{"ids":[...]}` |

Exit codes: `0` ok · `1` findings/violations/unknown queue · `2` bad directory or usage.

## Web UI

`PORT=3103 bun src/server/index.ts` → http://localhost:3103 — a vanilla SPA (Topology / Findings / Explain / Probe / Docs tabs) with CLI ⇄ UI parity: SVG topology graph with problem-edge highlighting, severity-filtered finding cards, per-queue explain (same data as `queuelens explain`), optional live depth probe, rendered docs. JSON API under `/api/*` (`/api/health`, `/api/report`, `POST /api/scan`, `/api/scan/reset`, `/api/history`, `/api/export`, `/api/graph`, `/api/explain/:queue`, `POST /api/probe`, `/api/docs`). No CDNs, no build step.

## Scan any project

The Topology tab's **Scan a project** card: type any project folder path on this machine and press **Scan project** — the static extractor parses that project's BullMQ / RabbitMQ topology and re-renders the graph, findings and mermaid export. **Demo fixture** restores the bundled example at any time, and the Probe tab joins the freshly scanned queue names with live Redis counters.

- API: `POST /api/scan {"path": "/path/to/project"}` · `POST /api/scan/reset`
- CLI parity: `queuelens scan /path/to/project` produces the same topology + findings

## UI extras

- **Scan history** — the last 8 scans with one-click reopen (`GET /api/history`)
- **Report export** — `⬇ JSON` / `⬇ MD` GitHub-ready downloads (`GET /api/export?format=json|md`)

## Limitations

Static analysis only: regex heuristics, not a type checker — dynamic queue names, aliased imports and queue factories are invisible; failure-handler detection uses a 2000-char window. The optional probe reports queue **depth counters**, not poison-job or per-job failure diagnosis. See `docs/DOCS.md` for the full honest list.

`npm run demo` rescans `fixtures/demo-worker` and exits **1** if the golden **11** findings drift.

## License

MIT © 2026 · Built by Anik Paul
