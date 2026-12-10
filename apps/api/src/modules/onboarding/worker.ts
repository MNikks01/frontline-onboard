import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import { handle, RetryLater, type AgentDeps, type Candidate } from "./agent.js";
import type { OnboardingRepository } from "./repository.js";

export interface WorkerDeps extends AgentDeps {
  repo: OnboardingRepository;
  metrics: Metrics;
  log: { error(obj: object, msg: string): void };
  random?: () => number;
}

/**
 * Handles one worker's waiting messages, in order, under that worker's lease. A retryable model or media failure
 * puts the message back with backoff and stops, so later messages wait their turn. A message that keeps failing for
 * any other reason is handed to a person rather than retried forever.
 */
export async function processCandidate(start: Candidate, d: WorkerDeps): Promise<void> {
  let c = start;
  try {
    const ctx = await d.repo.context(c.apiKeyId);
    for (const m of await d.repo.pending(c.id)) {
      try {
        const outcome = await handle(c, m, ctx, d);
        c = await d.repo.apply(c, m.id, outcome);
        d.metrics.messages.inc({ outcome: outcome.patch.status === "needs_human" ? "escalated" : "handled" });
      } catch (err) {
        if (err instanceof RetryLater && m.attempts < d.maxAttempts) {
          d.metrics.messages.inc({ outcome: "retry" });
          await d.repo.retry(m.id, backoffMs(m.attempts, d.random), err.message);
          return;
        }
        d.log.error({ err, candidateId: c.id, messageId: m.id }, "onboarding message failed");
        if (m.attempts < d.maxAttempts) {
          await d.repo.retry(m.id, backoffMs(m.attempts, d.random), "processing failed");
          return;
        }
        d.metrics.messages.inc({ outcome: "escalated" });
        c = await d.repo.apply(c, m.id, {
          patch: { status: "needs_human", escalation: "The agent could not handle a message" },
          replies: [],
          events: [{ kind: "escalated", detail: "The agent could not handle a message after retries" }],
        });
      }
    }
  } finally {
    await d.repo.release(c.id);
  }
}
