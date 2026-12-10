import type pg from "pg";
import type { Faq } from "../onboarding/domain.js";

export interface Shift {
  id: number;
  site: string;
  startsAt: string;
  endsAt: string;
  slots: number;
  booked: number;
}
interface ShiftRow {
  id: string;
  site: string;
  starts_at: Date;
  ends_at: Date;
  slots: number;
  booked: number;
}
const toShift = (r: ShiftRow): Shift => ({
  id: Number(r.id),
  site: r.site,
  startsAt: r.starts_at.toISOString(),
  endsAt: r.ends_at.toISOString(),
  slots: r.slots,
  booked: r.booked,
});

/** The agency's own setup: its WhatsApp number, the FAQ the agent answers from, and the shifts it offers. */
export class AgencyRepository {
  constructor(private readonly pool: pg.Pool) {}

  async get(owner: number): Promise<{ name: string; waPhoneNumberId: string | null } | undefined> {
    const { rows } = await this.pool.query<{ name: string; wa_phone_number_id: string | null }>(
      "SELECT name, wa_phone_number_id FROM agencies WHERE api_key_id = $1",
      [owner],
    );
    return rows[0] && { name: rows[0].name, waPhoneNumberId: rows[0].wa_phone_number_id };
  }

  /** Throws a unique violation if another agency already uses the WhatsApp number. */
  async put(owner: number, a: { name: string; waPhoneNumberId: string | null }): Promise<void> {
    await this.pool.query(
      `INSERT INTO agencies (api_key_id, name, wa_phone_number_id) VALUES ($1, $2, $3)
       ON CONFLICT (api_key_id) DO UPDATE SET name = EXCLUDED.name, wa_phone_number_id = EXCLUDED.wa_phone_number_id, updated_at = now()`,
      [owner, a.name, a.waPhoneNumberId],
    );
  }

  async ownerOfNumber(phoneNumberId: string): Promise<number | undefined> {
    const { rows } = await this.pool.query<{ api_key_id: string }>("SELECT api_key_id FROM agencies WHERE wa_phone_number_id = $1", [
      phoneNumberId,
    ]);
    return rows[0] && Number(rows[0].api_key_id);
  }

  async addFaq(owner: number, f: Omit<Faq, "id">): Promise<Faq> {
    const { rows } = await this.pool.query<{ id: string }>(
      "INSERT INTO faqs (api_key_id, question, answer_en, answer_hi, keywords) VALUES ($1, $2, $3, $4, $5) RETURNING id",
      [owner, f.question, f.answerEn, f.answerHi, f.keywords],
    );
    return { id: Number(rows[0]!.id), ...f };
  }

  async deleteFaq(owner: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query("DELETE FROM faqs WHERE api_key_id = $1 AND id = $2", [owner, id]);
    return rowCount === 1;
  }

  async addShift(owner: number, s: { site: string; startsAt: string; endsAt: string; slots: number }): Promise<Shift> {
    const { rows } = await this.pool.query<ShiftRow>(
      "INSERT INTO shifts (api_key_id, site, starts_at, ends_at, slots) VALUES ($1, $2, $3, $4, $5) RETURNING id, site, starts_at, ends_at, slots, booked",
      [owner, s.site, s.startsAt, s.endsAt, s.slots],
    );
    return toShift(rows[0]!);
  }

  async shifts(owner: number, upcoming: boolean, limit: number, offset: number): Promise<Shift[]> {
    const { rows } = await this.pool.query<ShiftRow>(
      `SELECT id, site, starts_at, ends_at, slots, booked FROM shifts WHERE api_key_id = $1 AND ($2::boolean IS FALSE OR starts_at > now())
       ORDER BY starts_at, id LIMIT $3 OFFSET $4`,
      [owner, upcoming, limit, offset],
    );
    return rows.map(toShift);
  }
}
