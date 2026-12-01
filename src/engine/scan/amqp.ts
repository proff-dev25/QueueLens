import type { ScanModel } from '../types';
import { lineAt } from './bullmq';

/**
 * Regex heuristics for RabbitMQ / amqplib patterns:
 *   assertExchange('name', 'type')   -> exchange node
 *   assertQueue('name')              -> queue node
 *   publish(exchange, routingKey, …) -> publish edge (default exchange '' -> direct queue publish)
 *   sendToQueue('name')              -> publish edge to queue
 *   consume('name', handler)         -> consumer (worker) node + consume edge
 *   bindQueue(queue, exchange)       -> binding (exchange feeds queue)
 */

const ASSERT_EXCHANGE = /assertExchange\s*\(\s*['"`]([A-Za-z0-9_.:-]+)['"`]\s*,\s*['"`]([A-Za-z0-9_]+)['"`]/g;
const ASSERT_QUEUE = /assertQueue\s*\(\s*['"`]([A-Za-z0-9_.:-]+)['"`]/g;
const PUBLISH = /\.publish\s*\(\s*['"`]([A-Za-z0-9_.:-]*)['"`]\s*,\s*['"`]([^'"`]*)['"`]/g;
const SEND_TO_QUEUE = /\.sendToQueue\s*\(\s*['"`]([A-Za-z0-9_.:-]+)['"`]/g;
const CONSUME = /\.consume\s*\(\s*['"`]([A-Za-z0-9_.:-]+)['"`]/g;
const BIND_QUEUE = /\.bindQueue\s*\(\s*['"`]([A-Za-z0-9_.:-]+)['"`]\s*,\s*['"`]([A-Za-z0-9_.:-]+)['"`]/g;

export function scanAmqp(file: string, text: string, model: ScanModel): void {
  for (const m of text.matchAll(ASSERT_EXCHANGE)) {
    if (!model.exchanges.some((e) => e.name === m[1])) {
      model.exchanges.push({ name: m[1], type: m[2], file, line: lineAt(text, m.index!) });
    }
  }
  for (const m of text.matchAll(ASSERT_QUEUE)) {
    if (!model.queues.some((q) => q.name === m[1])) {
      model.queues.push({ name: m[1], file, line: lineAt(text, m.index!), source: 'amqp' });
    }
  }
  for (const m of text.matchAll(PUBLISH)) {
    const exchange = m[1];
    const routingKey = m[2];
    const line = lineAt(text, m.index!);
    if (exchange === '') {
      // default exchange: first arg empty, second arg is the target queue name
      model.publishes.push({ target: routingKey, targetType: 'queue', file, line, repeatable: false });
    } else {
      model.publishes.push({
        target: exchange,
        targetType: 'exchange',
        jobName: routingKey || undefined,
        file,
        line,
        repeatable: false,
      });
    }
  }
  for (const m of text.matchAll(SEND_TO_QUEUE)) {
    model.publishes.push({ target: m[1], targetType: 'queue', file, line: lineAt(text, m.index!), repeatable: false });
  }
  for (const m of text.matchAll(CONSUME)) {
    model.workers.push({
      queue: m[1],
      file,
      line: lineAt(text, m.index!),
      source: 'amqp',
      hasFailureHandler: false,
    });
  }
  for (const m of text.matchAll(BIND_QUEUE)) {
    model.bindings.push({ queue: m[1], exchange: m[2], file, line: lineAt(text, m.index!) });
  }
}
