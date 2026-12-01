import type { ProbeResult } from './types';

/**
 * Optional live probe: connects to Redis and reads BullMQ depth counters
 * (waiting / active / completed / failed) per known queue.
 * NEVER throws — unreachable Redis degrades to a clear message, not a crash.
 */

const DEFAULT_URL = 'redis://127.0.0.1:6379';

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  p.catch(() => {}); // swallow late rejections if the timeout wins the race
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function probe(queueNames: string[], redisUrl?: string, timeoutMs = 2000): Promise<ProbeResult> {
  if (queueNames.length === 0) {
    return { status: 'skipped', message: 'No queues discovered in the last scan — nothing to probe.' };
  }
  const url = redisUrl || process.env.REDIS_URL || DEFAULT_URL;
  type RedisLike = import('ioredis').Redis;
  let conn: RedisLike | null = null;
  try {
    const { default: Redis } = await import('ioredis');
    conn = new Redis(url, {
      lazyConnect: true,
      connectTimeout: timeoutMs,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
      enableOfflineQueue: false,
    });
    conn.on('error', () => {});
    await withTimeout(conn.connect(), timeoutMs, `Redis not reachable at ${url} (timeout ${timeoutMs}ms)`);
    await withTimeout(conn.ping(), timeoutMs, `Redis ping timed out at ${url}`);

    const { Queue } = await import('bullmq');
    const queues: NonNullable<ProbeResult['queues']> = [];
    for (const name of queueNames) {
      const q = new Queue(name, { connection: conn });
      try {
        const [waiting, active, completed, failed] = await Promise.all([
          q.getWaitingCount(),
          q.getActiveCount(),
          q.getCompletedCount(),
          q.getFailedCount(),
        ]);
        queues.push({ name, waiting, active, completed, failed });
      } finally {
        await q.close().catch(() => {});
      }
    }
    return { status: 'ok', queues };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      status: 'unreachable',
      message: `Redis not reachable at ${url} — static analysis only (${detail}).`,
    };
  } finally {
    if (conn) {
      try {
        conn.disconnect();
      } catch {
        /* already closed */
      }
    }
  }
}
