import type pg from "pg";
import type { PageQuery } from "../../lib/params.js";
import { transaction } from "../../lib/tx.js";
import type { Inbound } from "../whatsapp/webhook.js";
import type { AgentContext, Candidate, Message, Outcome } from "./agent.js";
import { mask, say, type Faq, type Lang, type Status, type Step } from "./domain.js";

export interface CandidateSummary {
  id: number;
  phone: string;
  name: string | null;
  language: Lang | null;
  step: Step;
  status: Status;
  escalation: string | null;
  shift: { id: number; site: string; startsAt: string } | null;
  createdAt: string;
  updatedAt: string;
}

export interface CandidateDetail extends CandidateSummary {
  aadhaar: string | null;
  aadhaarSource: "document" | "typed" | null;
  documentName: string | null;
  bankAccount: string | null;
  ifsc: string | null;
  reviewNote: string | null;
  documents: { id: number; mediaType: string; sizeBytes: number; extracted: unknown; createdAt: string }[];
  events: { kind: string; detail: string; actor: string; at: string }[];
  /** The WhatsApp conversation, both directions, oldest first. */
  conversation: { direction: "in" | "out"; text: string; status: string | null; at: string }[];
}

interface SummaryRow {
  id: string;
  phone: string;
  name: string | null;
  language: Lang | null;
  step: Step;
  status: Status;
  escalation: string | null;
  shift_id: string | null;
  site: string | null;
  starts_at: Date | null;
  created_at: Date;
  updated_at: Date;
}
const SUMMARY = `c.id, c.phone, c.name, c.language, c.step, c.status, c.escalation, c.shift_id, s.site, s.starts_at, c.created_at, c.updated_at`;
const toSummary = (r: SummaryRow): CandidateSummary => ({
  id: Number(r.id),
  phone: r.phone,
  name: r.name,
  language: r.language,
  step: r.step,
  status: r.status,
  escalation: r.escalation,
  shift: r.shift_id && r.site && r.starts_at ? { id: Number(r.shift_id), site: r.site, startsAt: r.starts_at.toISOString() } : null,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

type Db = pg.Pool | pg.PoolClient;
const event = (db: Db, candidateId: number, kind: string, detail: string, actor: string) =>
  db.query("INSERT INTO events (candidate_id, kind, detail, actor) VALUES ($1, $2, $3, $4)", [candidateId, kind, detail, actor]);
const send = (db: Db, owner: number, candidateId: number, to: string, body: string) =>
  db.query("INSERT INTO outbox (api_key_id, candidate_id, to_phone, body) VALUES ($1, $2, $3, $4)", [owner, candidateId, to, body]);

const COLUMNS: Record<keyof Outcome["patch"], string> = {
  language: "language",
  step: "step",
  status: "status",
  name: "name",
  aadhaarLast4: "aadhaar_last4",
  aadhaarSource: "aadhaar_source",
  documentName: "document_name",
  bankAccount: "bank_account",
  ifsc: "ifsc",
  escalation: "escalation",
  reviewNote: "review_note",
  offeredShifts: "offered_shifts",
};

export class OnboardingRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** Queues a WhatsApp message, creating the worker's record on their first message. Redeliveries are dropped. */
  async receive(owner: number, m: Inbound): Promise<{ candidateId: number; duplicate: boolean }> {
    return transaction(this.pool, async (db) => {
      await db.query("INSERT INTO candidates (api_key_id, phone) VALUES ($1, $2) ON CONFLICT (api_key_id, phone) DO NOTHING", [
        owner,
        m.from,
      ]);
      const c = (await db.query<{ id: string }>("SELECT id FROM candidates WHERE api_key_id = $1 AND phone = $2", [owner, m.from]))
        .rows[0]!;
      const { rowCount } = await db.query(
        `INSERT INTO inbound (api_key_id, candidate_id, wa_message_id, kind, text, media_id, media_type) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (api_key_id, wa_message_id) DO NOTHING`,
        [owner, c.id, m.messageId, m.kind, m.text, m.mediaId, m.mediaType],
      );
      return { candidateId: Number(c.id), duplicate: rowCount === 0 };
    });
  }

  /**
   * Leases workers with messages waiting. The lease is per worker, so one person's messages are handled one at a time
   * and in order, while different people's run in parallel. SKIP LOCKED keeps processes from claiming the same worker.
   */
  async claim(limit: number, leaseMs: number): Promise<Candidate[]> {
    const { rows } = await this.pool.query<{
      id: string;
      api_key_id: string;
      phone: string;
      language: Lang | null;
      step: Step;
      status: Status;
      name: string | null;
      offered_shifts: string[];
    }>(
      `WITH due AS (
         SELECT c.id FROM candidates c
         WHERE c.id IN (SELECT candidate_id FROM inbound WHERE processed_at IS NULL AND run_after <= now())
           AND (c.locked_until IS NULL OR c.locked_until < now())
         ORDER BY c.id LIMIT $1 FOR UPDATE OF c SKIP LOCKED
       )
       UPDATE candidates c SET locked_until = now() + make_interval(secs => $2::float8 / 1000)
       FROM due WHERE c.id = due.id
       RETURNING c.id, c.api_key_id, c.phone, c.language, c.step, c.status, c.name, c.offered_shifts`,
      [limit, leaseMs],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      apiKeyId: Number(r.api_key_id),
      phone: r.phone,
      language: r.language,
      step: r.step,
      status: r.status,
      name: r.name,
      offeredShifts: r.offered_shifts.map(Number),
    }));
  }

  /** The worker's unhandled messages in order, stopping at the first one that is waiting out a retry. */
  async pending(candidateId: number): Promise<Message[]> {
    const { rows } = await this.pool.query<{
      id: string;
      attempts: number;
      kind: Message["kind"];
      text: string | null;
      media_id: string | null;
      media_type: string | null;
      due: boolean;
    }>(
      `SELECT id, attempts, kind, text, media_id, media_type, run_after <= now() AS due
       FROM inbound WHERE candidate_id = $1 AND processed_at IS NULL ORDER BY id LIMIT 20`,
      [candidateId],
    );
    const out: Message[] = [];
    for (const r of rows) {
      if (!r.due) break;
      out.push({ id: Number(r.id), attempts: r.attempts + 1, kind: r.kind, text: r.text, mediaId: r.media_id, mediaType: r.media_type });
    }
    return out;
  }

  async context(owner: number): Promise<AgentContext> {
    const [agency, faqs, shifts] = await Promise.all([
      this.pool.query<{ name: string }>("SELECT name FROM agencies WHERE api_key_id = $1", [owner]),
      this.faqs(owner),
      this.pool.query<{ id: string; site: string; starts_at: Date; ends_at: Date }>(
        `SELECT id, site, starts_at, ends_at FROM shifts WHERE api_key_id = $1 AND starts_at > now() AND booked < slots
         ORDER BY starts_at, id LIMIT 5`,
        [owner],
      ),
    ]);
    return {
      agencyName: agency.rows[0]?.name ?? "our agency",
      faqs,
      shifts: shifts.rows.map((s) => ({ id: Number(s.id), site: s.site, startsAt: s.starts_at, endsAt: s.ends_at })),
    };
  }

  /**
   * Applies one message's outcome in one transaction: the record, the document, the events, the replies and the shift
   * booking, then marks the message handled. A shift that filled up meanwhile drops the patch and sends `ifFull`.
   */
  async apply(c: Candidate, messageId: number, o: Outcome): Promise<Candidate> {
    return transaction(this.pool, async (db) => {
      let patch = o.patch;
      let replies = o.replies;
      let events = o.events;
      if (o.bookShift) {
        const booked = await db.query(
          "UPDATE shifts SET booked = booked + 1 WHERE id = $1 AND api_key_id = $2 AND booked < slots AND starts_at > now()",
          [o.bookShift.id, c.apiKeyId],
        );
        if (booked.rowCount === 1) {
          await db.query("UPDATE candidates SET shift_id = $2 WHERE id = $1", [c.id, o.bookShift.id]);
        } else {
          ({ patch, replies } = o.bookShift.ifFull);
          events = [{ kind: "shift", detail: "Picked a shift that had just filled up" }];
        }
      }
      // Column names come from the fixed map above, never from input; values are parameters.
      const keys = (Object.keys(COLUMNS) as (keyof Outcome["patch"])[]).filter((k) => patch[k] !== undefined);
      if (keys.length) {
        const sets = keys.map((k, i) => `${COLUMNS[k]} = $${i + 2}`);
        await db.query(`UPDATE candidates SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, [c.id, ...keys.map((k) => patch[k])]);
      }
      if (patch.status === "review") events = [...events, { kind: "completed", detail: "All steps done; waiting for review" }];
      if (o.document)
        await db.query("INSERT INTO documents (candidate_id, media_type, data, size_bytes, extracted) VALUES ($1, $2, $3, $4, $5)", [
          c.id,
          o.document.mediaType,
          o.document.data,
          o.document.data.length,
          o.document.extracted && JSON.stringify(o.document.extracted),
        ]);
      for (const e of events) await event(db, c.id, e.kind, e.detail, "agent");
      for (const r of replies) await send(db, c.apiKeyId, c.id, c.phone, r);
      await db.query("UPDATE inbound SET processed_at = now(), error = NULL WHERE id = $1", [messageId]);
      return { ...c, ...patch };
    });
  }

  async retry(messageId: number, delayMs: number, error: string): Promise<void> {
    await this.pool.query(
      `UPDATE inbound SET attempts = attempts + 1, error = $3, run_after = now() + make_interval(secs => $2::float8 / 1000)
       WHERE id = $1`,
      [messageId, delayMs, error],
    );
  }

  async release(candidateId: number): Promise<void> {
    await this.pool.query("UPDATE candidates SET locked_until = NULL WHERE id = $1", [candidateId]);
  }

  async faqs(owner: number): Promise<Faq[]> {
    const { rows } = await this.pool.query<{ id: string; question: string; answer_en: string; answer_hi: string; keywords: string[] }>(
      "SELECT id, question, answer_en, answer_hi, keywords FROM faqs WHERE api_key_id = $1 ORDER BY id LIMIT 100",
      [owner],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      question: r.question,
      answerEn: r.answer_en,
      answerHi: r.answer_hi,
      keywords: r.keywords,
    }));
  }

  async list(owner: number, f: { status?: Status | undefined; step?: Step | undefined }, page: PageQuery): Promise<CandidateSummary[]> {
    const { rows } = await this.pool.query<SummaryRow>(
      `SELECT ${SUMMARY} FROM candidates c LEFT JOIN shifts s ON s.id = c.shift_id
       WHERE c.api_key_id = $1 AND ($2::text IS NULL OR c.status = $2) AND ($3::text IS NULL OR c.step = $3)
       ORDER BY c.id DESC LIMIT $4 OFFSET $5`,
      [owner, f.status ?? null, f.step ?? null, page.limit, page.offset],
    );
    return rows.map(toSummary);
  }

  async get(owner: number, id: number): Promise<CandidateDetail | undefined> {
    const { rows } = await this.pool.query<
      SummaryRow & {
        aadhaar_last4: string | null;
        aadhaar_source: "document" | "typed" | null;
        document_name: string | null;
        bank_account: string | null;
        ifsc: string | null;
        review_note: string | null;
      }
    >(
      `SELECT ${SUMMARY}, c.aadhaar_last4, c.aadhaar_source, c.document_name, c.bank_account, c.ifsc, c.review_note
       FROM candidates c LEFT JOIN shifts s ON s.id = c.shift_id WHERE c.api_key_id = $1 AND c.id = $2`,
      [owner, id],
    );
    const r = rows[0];
    if (!r) return undefined;
    const [docs, events, convo] = await Promise.all([
      this.pool.query<{ id: string; media_type: string; size_bytes: number; extracted: unknown; created_at: Date }>(
        "SELECT id, media_type, size_bytes, extracted, created_at FROM documents WHERE candidate_id = $1 ORDER BY id",
        [id],
      ),
      this.pool.query<{ kind: string; detail: string; actor: string; at: Date }>(
        "SELECT kind, detail, actor, at FROM events WHERE candidate_id = $1 ORDER BY id",
        [id],
      ),
      this.pool.query<{ direction: "in" | "out"; text: string; status: string | null; at: Date }>(
        // Replies written in one transaction share a timestamp, so the row id keeps them in the order they were sent.
        `SELECT 'in' AS direction, coalesce(text, '[' || kind || ']') AS text, NULL AS status, received_at AS at, id FROM inbound WHERE candidate_id = $1
         UNION ALL
         SELECT 'out', body, status, created_at, id FROM outbox WHERE candidate_id = $1
         ORDER BY at, direction, id LIMIT 500`,
        [id],
      ),
    ]);
    return {
      ...toSummary(r),
      aadhaar: r.aadhaar_last4 && `XXXX XXXX ${r.aadhaar_last4}`,
      aadhaarSource: r.aadhaar_source,
      documentName: r.document_name,
      bankAccount: mask(r.bank_account),
      ifsc: r.ifsc,
      reviewNote: r.review_note,
      documents: docs.rows.map((d) => ({
        id: Number(d.id),
        mediaType: d.media_type,
        sizeBytes: d.size_bytes,
        extracted: d.extracted,
        createdAt: d.created_at.toISOString(),
      })),
      events: events.rows.map((e) => ({ kind: e.kind, detail: e.detail, actor: e.actor, at: e.at.toISOString() })),
      conversation: convo.rows.map((m) => ({ direction: m.direction, text: m.text, status: m.status, at: m.at.toISOString() })),
    };
  }

  async document(owner: number, id: number): Promise<{ mediaType: string; data: Buffer } | undefined> {
    const { rows } = await this.pool.query<{ media_type: string; data: Buffer }>(
      "SELECT d.media_type, d.data FROM documents d JOIN candidates c ON c.id = d.candidate_id WHERE c.api_key_id = $1 AND d.id = $2",
      [owner, id],
    );
    return rows[0] && { mediaType: rows[0].media_type, data: rows[0].data };
  }

  /** A person from the agency writes to the worker; the message goes out on WhatsApp and is logged. */
  async reply(owner: number, id: number, text: string, by: string): Promise<boolean> {
    return transaction(this.pool, async (db) => {
      const c = (
        await db.query<{ phone: string }>("SELECT phone FROM candidates WHERE api_key_id = $1 AND id = $2 FOR UPDATE", [owner, id])
      ).rows[0];
      if (!c) return false;
      await send(db, owner, id, c.phone, text);
      await event(db, id, "reply", "Replied on WhatsApp", by);
      return true;
    });
  }

  /** Hands a conversation back to the agent: it resumes where the worker left off, and re-asks the current step. */
  async resolve(
    owner: number,
    id: number,
    by: string,
    resume: (c: { step: Step; language: Lang | null }) => string,
  ): Promise<"ok" | "not_found" | "not_escalated"> {
    return transaction(this.pool, async (db) => {
      const c = (
        await db.query<{ phone: string; step: Step; language: Lang | null; status: Status }>(
          "SELECT phone, step, language, status FROM candidates WHERE api_key_id = $1 AND id = $2 FOR UPDATE",
          [owner, id],
        )
      ).rows[0];
      if (!c) return "not_found";
      if (c.status !== "needs_human") return "not_escalated";
      const status: Status = c.step === "done" ? "review" : "onboarding";
      await db.query("UPDATE candidates SET status = $2, escalation = NULL, updated_at = now() WHERE id = $1", [id, status]);
      await event(db, id, "resolved", "Handed back to the agent", by);
      await send(db, owner, id, c.phone, resume(c));
      return "ok";
    });
  }

  /** Approves or rejects a worker whose details are in review, and tells them on WhatsApp. */
  async decide(
    owner: number,
    id: number,
    d: { approve: boolean; note?: string | undefined; by: string },
  ): Promise<"ok" | "not_found" | "not_in_review"> {
    return transaction(this.pool, async (db) => {
      const c = (
        await db.query<{ phone: string; language: Lang | null; status: Status }>(
          "SELECT phone, language, status FROM candidates WHERE api_key_id = $1 AND id = $2 FOR UPDATE",
          [owner, id],
        )
      ).rows[0];
      if (!c) return "not_found";
      if (c.status !== "review") return "not_in_review";
      const l = c.language ?? "en";
      await db.query("UPDATE candidates SET status = $2, review_note = coalesce($3, review_note), updated_at = now() WHERE id = $1", [
        id,
        d.approve ? "approved" : "rejected",
        d.note ?? null,
      ]);
      await event(
        db,
        id,
        d.approve ? "approved" : "rejected",
        d.note ? `${d.approve ? "Approved" : "Rejected"}: ${d.note}` : d.approve ? "Approved" : "Rejected",
        d.by,
      );
      await send(db, owner, id, c.phone, d.approve ? say.approved(l) : say.rejected(l, d.note ?? "please contact the agency"));
      return "ok";
    });
  }

  /** The status dashboard: where workers are in the flow, who is waiting for a person, and how full the shifts are. */
  async dashboard(owner: number) {
    const [byStatus, bySteps, escalations, shifts, timing] = await Promise.all([
      this.pool.query<{ status: Status; n: number }>(
        "SELECT status, count(*)::int AS n FROM candidates WHERE api_key_id = $1 GROUP BY status",
        [owner],
      ),
      this.pool.query<{ step: Step; n: number }>(
        "SELECT step, count(*)::int AS n FROM candidates WHERE api_key_id = $1 AND status = 'onboarding' GROUP BY step",
        [owner],
      ),
      this.pool.query<SummaryRow>(
        `SELECT ${SUMMARY} FROM candidates c LEFT JOIN shifts s ON s.id = c.shift_id
         WHERE c.api_key_id = $1 AND c.status = 'needs_human' ORDER BY c.updated_at LIMIT 50`,
        [owner],
      ),
      this.pool.query<{ id: string; site: string; starts_at: Date; ends_at: Date; slots: number; booked: number }>(
        "SELECT id, site, starts_at, ends_at, slots, booked FROM shifts WHERE api_key_id = $1 AND starts_at > now() - interval '1 day' ORDER BY starts_at LIMIT 20",
        [owner],
      ),
      this.pool.query<{ median_minutes: number | null; finished: number }>(
        `SELECT (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM e.at - c.created_at) / 60))::float8 AS median_minutes,
           count(*)::int AS finished
         FROM candidates c JOIN LATERAL (SELECT min(at) AS at FROM events WHERE candidate_id = c.id AND kind = 'completed') e ON e.at IS NOT NULL
         WHERE c.api_key_id = $1 AND c.step = 'done'`,
        [owner],
      ),
    ]);
    const statuses = Object.fromEntries(byStatus.rows.map((r) => [r.status, r.n]));
    return {
      statuses: { onboarding: 0, needs_human: 0, review: 0, approved: 0, rejected: 0, ...statuses },
      steps: { language: 0, name: 0, aadhaar: 0, bank: 0, shift: 0, ...Object.fromEntries(bySteps.rows.map((r) => [r.step, r.n])) },
      escalations: escalations.rows.map(toSummary),
      shifts: shifts.rows.map((s) => ({
        id: Number(s.id),
        site: s.site,
        startsAt: s.starts_at.toISOString(),
        endsAt: s.ends_at.toISOString(),
        slots: s.slots,
        booked: s.booked,
      })),
      medianMinutesToFinish: timing.rows[0]?.median_minutes ?? null,
      finished: timing.rows[0]?.finished ?? 0,
    };
  }

  async backlog(): Promise<{ inbound: number; needsHuman: number }> {
    const { rows } = await this.pool.query<{ inbound: number; needs_human: number }>(
      `SELECT (SELECT count(*) FROM inbound WHERE processed_at IS NULL)::int AS inbound,
         (SELECT count(*) FROM candidates WHERE status = 'needs_human')::int AS needs_human`,
    );
    return { inbound: rows[0]!.inbound, needsHuman: rows[0]!.needs_human };
  }
}
