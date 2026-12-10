import type pg from "pg";

export interface OutMessage {
  id: number;
  attempts: number;
  to: string;
  body: string;
  /** The agency's WhatsApp Business number; null if the agency has not set one, so it cannot be sent. */
  phoneNumberId: string | null;
}

/** Outbound WhatsApp messages: written with the change they report, sent by the worker. */
export class OutboxRepository {
  constructor(private readonly pool: pg.Pool) {}

  async claim(limit: number, leaseMs: number): Promise<OutMessage[]> {
    const { rows } = await this.pool.query<{
      id: string;
      attempts: number;
      to_phone: string;
      body: string;
      wa_phone_number_id: string | null;
    }>(
      `WITH due AS (
         SELECT id FROM outbox
         WHERE (status = 'queued' AND run_after <= now()) OR (status = 'sending' AND locked_until < now())
         ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE outbox o SET status = 'sending', attempts = o.attempts + 1, locked_until = now() + make_interval(secs => $2::float8 / 1000)
       FROM due WHERE o.id = due.id
       RETURNING o.id, o.attempts, o.to_phone, o.body, (SELECT wa_phone_number_id FROM agencies a WHERE a.api_key_id = o.api_key_id)`,
      [limit, leaseMs],
    );
    return rows.map((r) => ({ id: Number(r.id), attempts: r.attempts, to: r.to_phone, body: r.body, phoneNumberId: r.wa_phone_number_id }));
  }

  async done(id: number, status: "sent" | "skipped" | "failed", detail: { providerId?: string; error?: string }): Promise<void> {
    await this.pool.query(
      `UPDATE outbox SET status = $2, locked_until = NULL, provider_id = $3, error = $4, sent_at = CASE WHEN $2 = 'sent' THEN now() END
       WHERE id = $1 AND status = 'sending'`,
      [id, status, detail.providerId ?? null, detail.error ?? null],
    );
  }

  async retry(id: number, delayMs: number, error: string): Promise<void> {
    await this.pool.query(
      `UPDATE outbox SET status = 'queued', locked_until = NULL, error = $3, run_after = now() + make_interval(secs => $2::float8 / 1000)
       WHERE id = $1 AND status = 'sending'`,
      [id, delayMs, error],
    );
  }

  async backlog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM outbox WHERE status IN ('queued', 'sending')");
    return rows[0]!.n;
  }
}
