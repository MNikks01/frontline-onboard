import { createHmac } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, type AppDeps } from "../../src/app.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import { LlmError, noLlm, type Llm } from "../../src/modules/llm/claude.js";
import { OnboardingRepository } from "../../src/modules/onboarding/repository.js";
import { processCandidate, type WorkerDeps } from "../../src/modules/onboarding/worker.js";
import { noWhatsApp, type WhatsApp } from "../../src/modules/whatsapp/client.js";
import { OutboxRepository } from "../../src/modules/whatsapp/outbox.js";
import { sendMessage } from "../../src/modules/whatsapp/sender.js";
import { inject } from "../inject.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `frontlineonboard_test_${process.pid}_${Date.now()}`;
const SECRET = "test-app-secret";
const NUMBER = "100200300";
const VALID = "234123412346";
const config: AppDeps["config"] = {
  LOG_LEVEL: "silent",
  RATE_LIMIT_PER_MINUTE: 1000,
  WEBHOOK_RATE_LIMIT_PER_MINUTE: 1000,
  TRUST_PROXY: false,
  CORS_ORIGINS: [],
  WHATSAPP_APP_SECRET: SECRET,
  WHATSAPP_VERIFY_TOKEN: "verify-me-please",
};
const BASE = Math.floor(Date.now() / 3_600_000) * 3_600_000;
const tomorrow = (h: number) => new Date(BASE + 86_400_000 + h * 3_600_000).toISOString();

describe.skipIf(!adminUrl)("frontline onboarding over WhatsApp (Postgres)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let repo: OnboardingRepository;
  let key: string;
  let otherKey: string;
  const auth = (k: string) => ({ authorization: `Bearer ${k}` });
  const post = (url: string, payload: object, k = key, headers: Record<string, string> = {}) =>
    inject(app, { method: "POST", url, headers: { ...auth(k), ...headers }, payload });
  const get = (url: string, k = key) => inject(app, { url, headers: auth(k) });
  const deps = (over: Partial<WorkerDeps> = {}): WorkerDeps => ({
    repo,
    llm: noLlm,
    whatsapp: noWhatsApp,
    metrics: createMetrics(),
    log: { error() {} },
    maxAttempts: 3,
    maxMediaBytes: 1_000_000,
    random: () => 0,
    ...over,
  });
  const drain = async (d = deps()) => {
    for (let i = 0; i < 50; i++) {
      await pool.query("UPDATE inbound SET run_after = now() WHERE processed_at IS NULL");
      const due = await repo.claim(10, 60_000);
      if (!due.length) return;
      await Promise.all(due.map((c) => processCandidate(c, d)));
    }
    throw new Error("queue did not drain");
  };
  let seq = 0;
  const webhook = (messages: object[], secret = SECRET) => {
    const body = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ changes: [{ value: { metadata: { phone_number_id: NUMBER }, messages } }] }],
    });
    return inject(app, {
      method: "POST",
      url: "/webhooks/whatsapp",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
      },
      payload: body,
    });
  };
  const text = (from: string, body: string) => ({ id: `wamid.${++seq}`, from, type: "text", text: { body } });
  const say = async (from: string, ...bodies: string[]) => {
    for (const b of bodies) expect((await webhook([text(from, b)])).statusCode).toBe(200);
    await drain();
  };
  const worker = async (phone: string) => {
    const list = (await get("/v1/candidates?limit=100")).json().candidates as { id: number; phone: string }[];
    return (await get(`/v1/candidates/${list.find((c) => c.phone === phone)!.id}`)).json();
  };
  const lastReply = async (phone: string) =>
    (await pool.query<{ body: string }>("SELECT body FROM outbox WHERE to_phone = $1 ORDER BY id DESC LIMIT 1", [phone])).rows[0]?.body;
  let bigShift: number;
  let tinyShift: number;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    for (const p of [admin, pool]) p.on("error", () => {});
    expect(await migrate(pool)).toEqual(["001_init.sql", "002_idempotency.sql"]);
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("test");
    otherKey = await keys.create("other");
    repo = new OnboardingRepository(pool);
    app = buildApp({ config, pool });
    const put = (payload: object, k = key) => inject(app, { method: "PUT", url: "/v1/agency", headers: auth(k), payload });
    expect((await put({ name: "QuickStaff", waPhoneNumberId: NUMBER })).statusCode).toBe(200);
    expect((await put({ name: "Copycat", waPhoneNumberId: NUMBER }, otherKey)).statusCode).toBe(409);
    expect(
      (
        await post("/v1/faqs", {
          question: "When is salary paid?",
          answerEn: "Salary is paid on the 7th of every month.",
          answerHi: "सैलरी हर महीने 7 तारीख को आती है।",
          keywords: ["salary", "सैलरी", "payment"],
        })
      ).statusCode,
    ).toBe(201);
    const shift = async (site: string, slots: number, h: number) => {
      const r = await post("/v1/shifts", { site, startsAt: tomorrow(h), endsAt: tomorrow(h + 8), slots }, key, {
        "idempotency-key": `shift-${site.replaceAll(" ", "-")}-0001`,
      });
      expect(r.statusCode).toBe(201);
      return Number(r.json().id);
    };
    bigShift = await shift("Bhiwandi Warehouse", 50, 0);
    tinyShift = await shift("Andheri Store", 1, 2);
    expect(await shift("Bhiwandi Warehouse", 50, 0)).toBe(bigShift); // idempotent retry
    expect((await post("/v1/shifts", { site: "Bad", startsAt: tomorrow(5), endsAt: tomorrow(1), slots: 1 })).statusCode).toBe(400);
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  it("onboards a worker end to end in Hindi, in order, from messages that arrive together", async () => {
    const phone = "919811111111";
    const burst = [text(phone, "namaste"), text(phone, "2"), text(phone, "रमेश कुमार"), text(phone, "2341 2341 2346")];
    expect((await webhook(burst)).json()).toEqual({ queued: 4 });
    expect((await webhook(burst)).json()).toEqual({ queued: 0 }); // Meta redelivers: dropped
    await drain();
    let w = await worker(phone);
    expect(w).toMatchObject({
      language: "hi",
      name: "रमेश कुमार",
      step: "bank",
      status: "onboarding",
      aadhaar: "XXXX XXXX 2346",
      aadhaarSource: "typed",
    });
    expect(JSON.stringify(w)).not.toContain(VALID);
    expect((await pool.query("SELECT count(*)::int AS n FROM candidates WHERE aadhaar_last4 = '2346'")).rows[0].n).toBe(1);

    await say(phone, "salary kab milega?");
    const replies = (await pool.query<{ body: string }>("SELECT body FROM outbox WHERE to_phone = $1 ORDER BY id", [phone])).rows.map(
      (r) => r.body,
    );
    expect(replies.slice(-2)).toEqual(["सैलरी हर महीने 7 तारीख को आती है।", expect.stringContaining("बैंक खाता")]);

    await say(phone, "123456789012 SBIN0001234");
    expect(await lastReply(phone)).toMatch(/^अपनी पहली शिफ्ट चुनें[\s\S]*1\. Bhiwandi Warehouse[\s\S]*2\. Andheri Store/);
    await say(phone, "1");
    w = await worker(phone);
    expect(w).toMatchObject({ step: "done", status: "review", bankAccount: "XXXX9012", ifsc: "SBIN0001234", shift: { id: bigShift } });
    expect(await lastReply(phone)).toMatch(/धन्यवाद.*आपकी शिफ्ट: Bhiwandi Warehouse/);
    expect(w.events.map((e: { kind: string }) => e.kind)).toEqual(["language", "name", "aadhaar", "faq", "bank", "shift", "completed"]);
    expect(w.conversation.filter((m: { direction: string }) => m.direction === "in")).toHaveLength(7);
    const out = w.conversation.filter((m: { direction: string }) => m.direction === "out").map((m: { text: string }) => m.text);
    expect(out.indexOf("आधार XXXX2346 दर्ज हो गया।")).toBeGreaterThanOrEqual(0);
    expect(out.indexOf("आधार XXXX2346 दर्ज हो गया।")).toBeLessThan(out.findIndex((t: string) => t.includes("बैंक खाता")));

    // Review: rejecting needs a reason; approving tells the worker.
    expect((await post(`/v1/candidates/${w.id}/decision`, { approve: false, by: "Asha" })).statusCode).toBe(400);
    expect((await post(`/v1/candidates/${w.id}/decision`, { approve: true, by: "Asha" })).statusCode).toBe(204);
    expect((await post(`/v1/candidates/${w.id}/decision`, { approve: true, by: "Asha" })).statusCode).toBe(409);
    expect(await lastReply(phone)).toBe("बधाई हो! आपका ऑनबोर्डिंग पूरा हो गया है।");
    expect((await get("/v1/shifts")).json().shifts.find((s: { id: number }) => s.id === bigShift).booked).toBe(1);
  });

  it("books the last slot of a shift once when two workers race for it", async () => {
    const a = "919822222221";
    const b = "919822222222";
    for (const p of [a, b]) await say(p, "hi", "1", "Worker Name", VALID, "123456789012 SBIN0001234");
    for (const p of [a, b]) await webhook([text(p, "2")]); // Andheri Store: 1 slot
    await drain();
    const [wa, wb] = [await worker(a), await worker(b)];
    const winner = [wa, wb].filter((w) => w.shift?.id === tinyShift);
    const loser = [wa, wb].find((w) => w.shift === null);
    expect(winner).toHaveLength(1);
    expect(loser).toMatchObject({ step: "shift", status: "onboarding" });
    const last2 = (
      await pool.query<{ body: string }>("SELECT body FROM outbox WHERE to_phone = $1 ORDER BY id DESC LIMIT 2", [loser.phone])
    ).rows;
    expect(last2[1]?.body).toBe("That shift just filled up. Please pick another.");
    expect(last2[0]?.body).toMatch(/^Pick your first shift[\s\S]*1\. Bhiwandi Warehouse/);
    expect(last2[0]?.body).not.toContain("Andheri Store");
    expect((await pool.query("SELECT booked FROM shifts WHERE id = $1", [tinyShift])).rows[0].booked).toBe(1);
  });

  it("hands the conversation to a person and back", async () => {
    const phone = "919833333333";
    await say(phone, "hello", "1", "Sunita Devi", "can I bring my sister?");
    let w = await worker(phone);
    expect(w).toMatchObject({
      status: "needs_human",
      step: "aadhaar",
      escalation: "Question the agent could not answer: can I bring my sister?",
    });
    expect(await lastReply(phone)).toMatch(/Someone from our team/);
    await say(phone, "hello??");
    expect(await lastReply(phone)).toMatch(/Someone from our team/); // the agent stays quiet while a person has it
    expect((await get("/v1/dashboard")).json().escalations.map((e: { id: number }) => e.id)).toContain(w.id);

    expect((await post(`/v1/candidates/${w.id}/reply`, { text: "Yes, she can apply too.", by: "Asha" })).statusCode).toBe(204);
    expect((await post(`/v1/candidates/${w.id}/resolve`, { by: "Asha" })).statusCode).toBe(204);
    expect((await post(`/v1/candidates/${w.id}/resolve`, { by: "Asha" })).statusCode).toBe(409);
    w = await worker(phone);
    expect(w).toMatchObject({ status: "onboarding", escalation: null });
    expect(await lastReply(phone)).toBe("Send a photo of your Aadhaar card, or type your 12-digit Aadhaar number.");
    expect(w.events.slice(-2).map((e: { actor: string }) => e.actor)).toEqual(["Asha", "Asha"]);
    await say(phone, "help");
    expect((await worker(phone)).status).toBe("needs_human");
  });

  it("downloads an Aadhaar photo, reads it with Claude, and serves it only to the agency", async () => {
    const phone = "919844444444";
    await say(phone, "hi", "1", "Ramesh Kumar");
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const whatsapp: WhatsApp = {
      enabled: true,
      send: () => Promise.resolve("x"),
      media: () => Promise.resolve({ data: jpeg, mediaType: "image/jpeg" }),
    };
    let limited = true;
    const llm: Llm = {
      ...noLlm,
      enabled: true,
      readId: () =>
        limited
          ? Promise.reject(new LlmError("model rate limited", true))
          : Promise.resolve({ docType: "aadhaar", name: "RAMESH KUMAR", idNumber: "2341 2341 2346" }),
    };
    await webhook([{ id: `wamid.${++seq}`, from: phone, type: "image", image: { id: "media-1", mime_type: "image/jpeg" } }]);
    const d = deps({ whatsapp, llm });
    const [c] = await repo.claim(10, 60_000);
    await processCandidate(c!, d);
    expect((await pool.query("SELECT attempts, error FROM inbound WHERE processed_at IS NULL")).rows).toEqual([
      { attempts: 1, error: "model rate limited" },
    ]);
    limited = false;
    await drain(d);
    const w = await worker(phone);
    expect(w).toMatchObject({
      step: "bank",
      aadhaar: "XXXX XXXX 2346",
      aadhaarSource: "document",
      documentName: "RAMESH KUMAR",
      reviewNote: null,
    });
    expect(w.documents).toHaveLength(1);
    expect(w.documents[0].extracted).toEqual({ docType: "aadhaar", name: "RAMESH KUMAR", idNumber: "XXXXXXXX2346" });
    const doc = await get(`/v1/documents/${w.documents[0].id}`);
    expect(doc.statusCode).toBe(200);
    expect(doc.headers["content-type"]).toBe("image/jpeg");
    expect(doc.headers["cache-control"]).toBe("no-store");
    expect((await get(`/v1/documents/${w.documents[0].id}`, otherKey)).statusCode).toBe(404);
  });

  it("refuses unsigned webhooks and scopes everything to the agency's key", async () => {
    expect((await webhook([text("919855555555", "hi")], "wrong-secret")).statusCode).toBe(401);
    expect((await inject(app, { method: "POST", url: "/webhooks/whatsapp", payload: { object: "x", entry: [] } })).statusCode).toBe(401);
    const handshake = await inject(app, {
      url: "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me-please&hub.challenge=abc123",
    });
    expect(handshake.body).toBe("abc123");
    const id = (await get("/v1/candidates?limit=1")).json().candidates[0].id;
    expect((await get(`/v1/candidates/${id}`, otherKey)).statusCode).toBe(404);
    expect((await post(`/v1/candidates/${id}/reply`, { text: "x", by: "y" }, otherKey)).statusCode).toBe(404);
    expect((await get("/v1/candidates", otherKey)).json().candidates).toEqual([]);
    expect((await get("/v1/faqs", otherKey)).json().faqs).toEqual([]);
    expect((await inject(app, "/v1/candidates")).statusCode).toBe(401);
  });

  it("shows the funnel on the dashboard, and never lets two processes take the same worker", async () => {
    const d = (await get("/v1/dashboard")).json();
    expect(d.statuses).toMatchObject({ approved: 1, needs_human: 1 });
    expect(d.steps.shift).toBe(1);
    expect(d.finished).toBeGreaterThanOrEqual(2);
    expect(d.shifts.find((s: { id: number }) => s.id === tinyShift)).toMatchObject({ slots: 1, booked: 1 });

    for (let i = 0; i < 6; i++) await webhook([text(`91986666666${i}`, "hi"), text(`91986666666${i}`, "1")]);
    const [a, b] = await Promise.all([repo.claim(4, 60_000), repo.claim(4, 60_000)]);
    const ids = [...a, ...b].map((c) => c.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    await Promise.all([...a, ...b].map((c) => processCandidate(c, deps())));
    expect((await repo.backlog()).inbound).toBe(0);

    const outbox = new OutboxRepository(pool);
    const all = (await Promise.all([outbox.claim(500, 60_000), outbox.claim(500, 60_000)])).flat();
    expect(new Set(all.map((m) => m.id)).size).toBe(all.length);
    await Promise.all(
      all.map((m) => sendMessage(m, { outbox, whatsapp: noWhatsApp, metrics: createMetrics(), log: { error() {} }, maxAttempts: 3 })),
    );
    expect(await outbox.backlog()).toBe(0);
  });
});
