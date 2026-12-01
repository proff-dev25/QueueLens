/**
 * QueueLens demo fixture — statically scanned, never executed.
 * Deliberately import-free so the scanner can process it in isolation.
 */

const emailQueue = new Queue('emails', { connection });

const reportQueue = new Queue('reports', { connection });

const analyticsQueue = new Queue('analytics', { connection });

const billingQueue = new Queue('billing', { connection });

const imageQueue = new Queue('images', { connection });

const maintenanceQueue = new Queue('maintenance', { connection });

export {};
