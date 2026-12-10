import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import { SendError, type WhatsApp } from "./client.js";
import type { OutboxRepository, OutMessage } from "./outbox.js";

export interface SendDeps {
  outbox: Pick<OutboxRepository, "done" | "retry">;
  whatsapp: WhatsApp;
  metrics: Metrics;
  log: { error(obj: object, msg: string): void };
  maxAttempts: number;
  random?: () => number;
}

/**
 * Sends one outbound message. Only failures where Meta did not take the message (429, 5xx, network) are retried, with
 * backoff, so a message is not sent twice; anything else fails for good and shows on the worker's record.
 */
export async function sendMessage(m: OutMessage, d: SendDeps): Promise<void> {
  const from = m.phoneNumberId;
  if (!d.whatsapp.enabled || !from) {
    d.metrics.whatsapp.inc({ direction: "out", status: "skipped" });
    return d.outbox.done(m.id, "skipped", {
      error: d.whatsapp.enabled ? "The agency has no WhatsApp number set" : "WhatsApp is not configured",
    });
  }
  try {
    const providerId = await d.metrics.track("whatsapp", () => d.whatsapp.send(from, m.to, m.body));
    d.metrics.whatsapp.inc({ direction: "out", status: "sent" });
    await d.outbox.done(m.id, "sent", { providerId });
  } catch (err) {
    const e = err instanceof SendError ? err : new SendError("send failed", false);
    if (e.retryable && m.attempts < d.maxAttempts) {
      d.metrics.whatsapp.inc({ direction: "out", status: "retry" });
      return d.outbox.retry(m.id, backoffMs(m.attempts, d.random), e.message);
    }
    d.metrics.whatsapp.inc({ direction: "out", status: "failed" });
    d.log.error({ err, outboxId: m.id }, "WhatsApp message failed");
    await d.outbox.done(m.id, "failed", { error: e.message });
  }
}
