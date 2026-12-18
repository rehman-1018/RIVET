// Runs one pass of the Stage Two durable background queues (pending portal submissions, workload auto-assignment jobs, and email outbox).
import { adminClient } from '../src/db';
import { processEmailOutbox } from '../src/lib/email-outbox';
import { processWorkloadQueue } from '../src/lib/workload-auto';
import { retryPendingCustomerSubmissions } from '../src/lib/portal-feedback';

try {
  process.loadEnvFile('.env.local');
} catch {
  /* shell env */
}

const admin = adminClient();
const submissions = await retryPendingCustomerSubmissions(admin, 25);
const workload = await processWorkloadQueue(admin, { limit: 30 });
const outbox = await processEmailOutbox(admin, { limit: 30 });

console.log(JSON.stringify({ ok: true, submissions, workload, outbox }, null, 2));
