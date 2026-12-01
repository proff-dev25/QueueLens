/**
 * Demo fixture — producers. Each call below enqueues one job on a queue
 * declared in queues.ts (resolving the var map across files is the point).
 */

emailQueue.add(
  'send-welcome',
  { userId: 42, email: 'user@example.com' },
  { retries: 3, backoff: { type: 'exponential', delay: 1000 } },
);

analyticsQueue.add('track-event', { userId: 42, event: 'pageview' });

imageQueue.add('resize', { imageId: 'img_2049', width: 1280 }, { retries: 999999 });

reportQueue.add('generate-daily', { range: 'yesterday' });

maintenanceQueue.add('pulse', { fine: true }, { repeat: { pattern: '* * * * *' } });

maintenanceQueue.add('heartbeat', { fine: true }, { repeat: { pattern: '* * * * *' } });

maintenanceQueue.add('digest', { windowHours: 24 }, { repeat: { pattern: '0 0 * * *' } });

export {};
