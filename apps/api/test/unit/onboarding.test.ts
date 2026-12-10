import { describe, expect, it } from "vitest";
import { createMetrics } from "../../src/lib/metrics.js";
import { LlmError, noLlm, type Llm } from "../../src/modules/llm/claude.js";
import { handle, RetryLater, type AgentDeps, type Candidate, type Message } from "../../src/modules/onboarding/agent.js";
import {
  isHelp,
  looksLikeQuestion,
  matchFaq,
  namesMatch,
  parseAadhaar,
  parseBank,
  parseChoice,
  parseLanguage,
  parseName,
  verhoeffValid,
} from "../../src/modules/onboarding/domain.js";
import { noWhatsApp, type WhatsApp } from "../../src/modules/whatsapp/client.js";

const VALID = "234123412346";

describe("KYC format checks", () => {
  it("checks the Aadhaar Verhoeff digit and accepts the usual spacing", () => {
    expect(verhoeffValid(VALID)).toBe(true);
    expect(verhoeffValid("234123412347")).toBe(false);
    expect(parseAadhaar("2341 2341 2346")).toBe(VALID);
    expect(parseAadhaar("my aadhaar is 4987-6543-2102")).toBe("498765432102");
    expect(parseAadhaar("2341 2341 2347")).toBeUndefined(); // one digit wrong
    expect(parseAadhaar("123412341234")).toBeUndefined(); // cannot start with 0 or 1
    expect(parseAadhaar("23412341234")).toBeUndefined();
  });

  it("reads an account number and IFSC in either order", () => {
    expect(parseBank("123456789012 sbin0001234")).toEqual({ account: "123456789012", ifsc: "SBIN0001234" });
    expect(parseBank("IFSC: HDFC0ABC123, A/c 50100123456789")).toEqual({ account: "50100123456789", ifsc: "HDFC0ABC123" });
    expect(parseBank("123456789012")).toBeUndefined();
    expect(parseBank("SBIN0001234 12345")).toBeUndefined();
  });

  it("reads names, languages and choices", () => {
    expect(parseName("  ramesh   kumar ")).toBe("ramesh kumar");
    expect(parseName("रमेश कुमार")).toBe("रमेश कुमार");
    expect(parseName("ramesh 123")).toBeUndefined();
    expect(parseName("x")).toBeUndefined();
    expect(parseLanguage("2")).toBe("hi");
    expect(parseLanguage("हिंदी")).toBe("hi");
    expect(parseLanguage("English")).toBe("en");
    expect(parseLanguage("3")).toBeUndefined();
    expect(parseChoice("2", 3)).toBe(2);
    expect(parseChoice("4", 3)).toBeUndefined();
    expect(namesMatch("Ramesh Kumar", "RAMESH KUMAR YADAV")).toBe(true);
    expect(namesMatch("Suresh Kumar", "RAMESH KUMAR")).toBe(false);
  });

  it("spots help requests and questions, in English and Hindi", () => {
    expect(isHelp("help")).toBe(true);
    expect(isHelp("मदद")).toBe(true);
    expect(isHelp("help me fill bank details")).toBe(false);
    expect(looksLikeQuestion("salary kab milega")).toBe(true);
    expect(looksLikeQuestion("सैलरी कब मिलेगी?")).toBe(true);
    expect(looksLikeQuestion("Ramesh Kumar")).toBe(false);
  });
});

const FAQS = [
  {
    id: 1,
    question: "When is salary paid?",
    answerEn: "Salary is paid on the 7th.",
    answerHi: "सैलरी हर महीने 7 तारीख को आती है।",
    keywords: ["salary", "सैलरी", "payment"],
  },
  {
    id: 2,
    question: "What are the shift timings?",
    answerEn: "Shifts are 8 hours.",
    answerHi: "शिफ्ट 8 घंटे की होती है।",
    keywords: ["shift timing", "timing"],
  },
];
const SHIFT = { id: 7, site: "Bhiwandi Warehouse", startsAt: new Date("2026-12-14T03:30:00Z"), endsAt: new Date("2026-12-14T11:30:00Z") };
const ctx = { agencyName: "QuickStaff", faqs: FAQS, shifts: [SHIFT] };
const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  id: 1,
  apiKeyId: 1,
  phone: "919876543210",
  language: "en",
  step: "name",
  status: "onboarding",
  name: null,
  offeredShifts: [7],
  ...over,
});
const text = (t: string, attempts = 1): Message => ({ id: 1, attempts, kind: "text", text: t, mediaId: null, mediaType: null });
const photo: Message = { id: 2, attempts: 1, kind: "image", text: null, mediaId: "media-1", mediaType: "image/jpeg" };
const deps = (over: Partial<AgentDeps> = {}): AgentDeps => ({
  llm: noLlm,
  whatsapp: noWhatsApp,
  metrics: createMetrics(),
  maxMediaBytes: 1_000_000,
  maxAttempts: 3,
  ...over,
});

describe("onboarding agent", () => {
  it("walks a worker from the first hello to a booked shift", async () => {
    let o = await handle(candidate({ step: "language", language: null }), text("hi"), ctx, deps());
    expect(o.replies[0]).toContain("Welcome to QuickStaff");
    o = await handle(candidate({ step: "language", language: null }), text("2"), ctx, deps());
    expect(o.patch).toEqual({ language: "hi", step: "name" });
    expect(o.replies[0]).toContain("आपका पूरा नाम");
    o = await handle(candidate(), text("Ramesh Kumar"), ctx, deps());
    expect(o.patch).toEqual({ name: "Ramesh Kumar", step: "aadhaar" });
    o = await handle(candidate({ step: "aadhaar" }), text("2341 2341 2347"), ctx, deps());
    expect(o.patch).toEqual({});
    expect(o.replies[0]).toMatch(/does not look right/);
    o = await handle(candidate({ step: "aadhaar" }), text(VALID), ctx, deps());
    expect(o.patch).toEqual({ aadhaarLast4: "2346", aadhaarSource: "typed", step: "bank" });
    expect(JSON.stringify(o)).not.toContain(VALID); // only the last four digits leave the agent
    o = await handle(candidate({ step: "bank" }), text("123456789012 SBIN0001234"), ctx, deps());
    expect(o.patch).toMatchObject({ bankAccount: "123456789012", ifsc: "SBIN0001234", step: "shift" });
    expect(o.replies[0]).toMatch(/1\. Bhiwandi Warehouse, Mon, 14 Dec, 9:00 am – 5:00 pm/i);
    expect(o.patch.offeredShifts).toEqual([7]);
    o = await handle(candidate({ step: "shift" }), text("1"), ctx, deps());
    expect(o.patch).toEqual({ step: "done", status: "review" });
    expect(o.bookShift?.id).toBe(7);
  });

  it("reads the worker's number against the list they were shown, even after it changed", async () => {
    const later = { ...SHIFT, id: 8, site: "Thane Depot" };
    // They saw [7, 8]; shift 7 has since filled, so "1" must not book Thane Depot.
    let o = await handle(candidate({ step: "shift", offeredShifts: [7, 8] }), text("1"), { ...ctx, shifts: [later] }, deps());
    expect(o.bookShift).toBeUndefined();
    expect(o.replies[0]).toBe("That shift just filled up. Please pick another.");
    expect(o.patch).toEqual({ step: "shift", offeredShifts: [8] });
    o = await handle(candidate({ step: "shift", offeredShifts: [7, 8] }), text("2"), { ...ctx, shifts: [SHIFT, later] }, deps());
    expect(o.bookShift?.id).toBe(8);
  });

  it("finishes without a shift when none are open", async () => {
    const o = await handle(candidate({ step: "bank" }), text("123456789012 SBIN0001234"), { ...ctx, shifts: [] }, deps());
    expect(o.patch).toMatchObject({ step: "done", status: "review" });
    expect(o.replies[0]).toMatch(/No shifts are open/);
  });

  it("answers FAQ questions mid-flow and re-asks the step; escalates what it cannot answer", async () => {
    let o = await handle(candidate({ step: "bank", language: "hi" }), text("salary kab milega?"), ctx, deps());
    expect(o.patch).toEqual({});
    expect(o.replies).toEqual(["सैलरी हर महीने 7 तारीख को आती है।", expect.stringContaining("बैंक खाता")]);
    o = await handle(candidate({ step: "bank" }), text("can I bring my brother?"), ctx, deps());
    expect(o.patch).toMatchObject({ status: "needs_human" });
    expect(o.patch.escalation).toMatch(/could not answer: can I bring my brother/);
    o = await handle(candidate({ step: "aadhaar" }), text("HELP"), ctx, deps());
    expect(o.patch).toEqual({ status: "needs_human", escalation: "Asked for a person" });
    o = await handle(candidate({ status: "needs_human" }), text("hello?"), ctx, deps());
    expect(o.replies).toEqual([]);
    expect(matchFaq("what is the shift timing", FAQS)?.id).toBe(2);
  });

  it("uses Claude for answers, escalates when no FAQ applies, and retries a rate-limited call", async () => {
    const llm = (r: Llm["answer"]): Llm => ({ ...noLlm, enabled: true, answer: r });
    let o = await handle(
      candidate({ step: "name" }),
      text("When do I get paid?"),
      ctx,
      deps({ llm: llm(() => Promise.resolve({ faqIds: [1], answer: "On the 7th." })) }),
    );
    expect(o.replies[0]).toBe("On the 7th.");
    o = await handle(
      candidate({ step: "name" }),
      text("Is there a bus?"),
      ctx,
      deps({ llm: llm(() => Promise.resolve({ faqIds: [], answer: "" })) }),
    );
    expect(o.patch.status).toBe("needs_human");
    o = await handle(
      candidate({ step: "name" }),
      text("Is there a bus?"),
      ctx,
      deps({ llm: llm(() => Promise.resolve({ faqIds: [99], answer: "Yes" })) }),
    );
    expect(o.patch.status).toBe("needs_human"); // an id that is not in the FAQ does not count
    const limited = llm(() => Promise.reject(new LlmError("model rate limited", true)));
    await expect(handle(candidate(), text("When is salary paid?"), ctx, deps({ llm: limited }))).rejects.toBeInstanceOf(RetryLater);
    o = await handle(candidate(), text("When is salary paid?", 3), ctx, deps({ llm: limited }));
    expect(o.replies[0]).toBe("Salary is paid on the 7th."); // retries spent: keyword rules answer
  });

  it("reads the Aadhaar number from a photo, keeps only the last four digits, and flags a name mismatch", async () => {
    const image = Buffer.from("fake jpeg");
    const whatsapp: WhatsApp = {
      enabled: true,
      send: () => Promise.resolve("x"),
      media: () => Promise.resolve({ data: image, mediaType: "image/jpeg" }),
    };
    const reader = (idNumber: string | null, docType: "aadhaar" | "pan" = "aadhaar"): Llm => ({
      ...noLlm,
      enabled: true,
      readId: () => Promise.resolve({ docType, name: "SURESH KUMAR", idNumber }),
    });
    let o = await handle(
      candidate({ step: "aadhaar", name: "Ramesh Kumar" }),
      photo,
      ctx,
      deps({ whatsapp, llm: reader("2341 2341 2346") }),
    );
    expect(o.patch).toMatchObject({ aadhaarLast4: "2346", aadhaarSource: "document", documentName: "SURESH KUMAR", step: "bank" });
    expect(o.patch.reviewNote).toMatch(/differs/);
    expect(o.document).toMatchObject({ mediaType: "image/jpeg", data: image, extracted: { idNumber: "XXXXXXXX2346" } });
    expect(JSON.stringify(o.document?.extracted)).not.toContain(VALID);

    o = await handle(candidate({ step: "aadhaar" }), photo, ctx, deps({ whatsapp, llm: reader(null) }));
    expect(o.patch).toEqual({});
    expect(o.replies[0]).toMatch(/could not read the number/);
    expect(o.document?.extracted).toMatchObject({ idNumber: null });
    o = await handle(candidate({ step: "aadhaar" }), photo, ctx, deps({ whatsapp, llm: reader("ABCDE1234F", "pan") }));
    expect(o.patch).toEqual({});
    o = await handle(candidate({ step: "aadhaar" }), photo, ctx, deps());
    expect(o.events[0]?.detail).toMatch(/without a WhatsApp token/);
    o = await handle(candidate({ step: "name" }), photo, ctx, deps({ whatsapp }));
    expect(o.replies[0]).toMatch(/text message/);
  });
});
