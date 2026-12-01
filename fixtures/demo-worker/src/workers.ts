/**
 * Demo fixture — consumers. emailWorker is the "clean" one: it wires both
 * failure handlers. The other two intentionally omit them.
 */

const emailWorker = new Worker('emails', async (job) => {
  await mailer.send(job.data);
});

emailWorker.on('failed', (job, err) => {
  log.warn(`job ${job?.id ?? '?'} failed`, err);
});

emailWorker.on('error', (err) => {
  log.error(err);
});

const reportWorker = new Worker('reports', async (job) => {
  await db.reports.insert(job.data);
});

const billingWorker = new Worker('billing', async (job) => {
  await invoices.charge(job.data);
});

export {};
