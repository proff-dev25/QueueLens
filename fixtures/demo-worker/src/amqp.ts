/**
 * Demo fixture — RabbitMQ flavoured side of the topology (amqplib style).
 * The logs-ex exchange is published to but nothing is bound to it;
 * audit-trail is consumed but nothing is ever published to it.
 */

channel.assertExchange('logs-ex', 'topic', { durable: false });

channel.publish('logs-ex', 'app.error', payload);

channel.assertQueue('audit-trail', { durable: true });

channel.consume('audit-trail', async (msg) => {
  await store.record(msg);
});

export {};
