import type { Metrics } from "../../lib/metrics.js";
import { LlmError, type IdReading, type Llm } from "../llm/claude.js";
import { SendError, type WhatsApp } from "../whatsapp/client.js";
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
  say,
  shiftLabel,
  type Faq,
  type Lang,
  type Status,
  type Step,
} from "./domain.js";

export interface Candidate {
  id: number;
  apiKeyId: number;
  phone: string;
  language: Lang | null;
  step: Step;
  status: Status;
  name: string | null;
  /** Shift ids in the order they were last listed to the worker. */
  offeredShifts: number[];
}

export interface Message {
  id: number;
  attempts: number;
  kind: "text" | "image" | "document" | "other";
  text: string | null;
  mediaId: string | null;
  mediaType: string | null;
}

export interface OpenShift {
  id: number;
  site: string;
  startsAt: Date;
  endsAt: Date;
}

/** What handling one message changes. The repository applies it in one transaction. */
export interface Outcome {
  patch: Partial<{
    language: Lang;
    step: Step;
    status: Status;
    name: string;
    aadhaarLast4: string;
    aadhaarSource: "document" | "typed";
    documentName: string | null;
    bankAccount: string;
    ifsc: string;
    escalation: string | null;
    reviewNote: string;
    offeredShifts: number[];
  }>;
  replies: string[];
  events: { kind: string; detail: string }[];
  document?: { mediaType: string; data: Buffer; extracted: IdReading | null };
  /** Book this shift; if it filled up meanwhile, the patch and replies are replaced by `ifFull`. */
  bookShift?: { id: number; ifFull: Pick<Outcome, "patch" | "replies"> };
}

export interface AgentContext {
  agencyName: string;
  faqs: Faq[];
  shifts: OpenShift[];
}

export interface AgentDeps {
  llm: Llm;
  whatsapp: WhatsApp;
  metrics: Metrics;
  maxMediaBytes: number;
  /** Retryable model or media failures are retried this many times before the agent falls back. */
  maxAttempts: number;
}

/** A retryable failure: the caller puts the message back on the queue with backoff. */
export class RetryLater extends Error {}

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
type ImageType = (typeof IMAGE_TYPES)[number];
const isImage = (t: string): t is ImageType => (IMAGE_TYPES as readonly string[]).includes(t);

const prompt = (c: Candidate, l: Lang, ctx: AgentContext): string => {
  switch (c.step) {
    case "language":
      return say.pickLanguage();
    case "name":
      return say.askName(l);
    case "aadhaar":
      return say.askAadhaar(l);
    case "bank":
      return say.askBank(l);
    case "shift":
      return ctx.shifts.length
        ? say.askShift(
            l,
            ctx.shifts.map((s) => shiftLabel(s, l)),
          )
        : say.noShifts(l);

    case "done":
      return say.inReview(l);
  }
};

const escalate = (l: Lang, reason: string): Outcome => ({
  patch: { status: "needs_human", escalation: reason },
  replies: [say.escalated(l)],
  events: [{ kind: "escalated", detail: reason }],
});

/** Lists the open shifts and remembers the order, so the worker's number is read against the list they saw. */
function offer(l: Lang, shifts: OpenShift[], before: string[] = []): Pick<Outcome, "patch" | "replies"> {
  if (!shifts.length)
    return { patch: { step: "done", status: "review", offeredShifts: [] }, replies: [...before, say.noShifts(l), say.done(l, null)] };
  return {
    patch: { step: "shift", offeredShifts: shifts.map((s) => s.id) },
    replies: [
      ...before,
      say.askShift(
        l,
        shifts.map((s) => shiftLabel(s, l)),
      ),
    ],
  };
}

/**
 * The onboarding agent: one message in, one outcome out. It moves the worker through language, name, Aadhaar, bank
 * and shift; answers questions from the agency's FAQ (Claude, or keyword rules without it); and hands the
 * conversation to a person when asked, or when it cannot answer.
 */
export async function handle(c: Candidate, m: Message, ctx: AgentContext, d: AgentDeps): Promise<Outcome> {
  const l: Lang = c.language ?? "en";
  const text = m.text ?? "";

  if (m.kind === "text" && isHelp(text)) return escalate(l, "Asked for a person");
  if (c.status === "needs_human")
    return { patch: {}, replies: [], events: [{ kind: "message", detail: "Message while waiting for the team" }] };
  if (c.status !== "onboarding") {
    if (m.kind === "text" && looksLikeQuestion(text)) return answer(c, l, text, ctx, d, false, m.attempts);
    return { patch: {}, replies: c.status === "review" ? [say.inReview(l)] : [], events: [] };
  }

  if (c.step === "language") {
    const lang = m.kind === "text" ? parseLanguage(text) : undefined;
    if (!lang) return { patch: {}, replies: [say.welcome(ctx.agencyName)], events: [] };
    return {
      patch: { language: lang, step: "name" },
      replies: [say.askName(lang)],
      events: [{ kind: "language", detail: lang === "hi" ? "Hindi" : "English" }],
    };
  }

  if (c.step === "aadhaar" && (m.kind === "image" || m.kind === "document")) return readAadhaar(c, l, m, d);
  if (m.kind !== "text") return { patch: {}, replies: [say.textOnly(l), prompt(c, l, ctx)], events: [] };

  switch (c.step) {
    case "name": {
      const name = parseName(text);
      if (name && !looksLikeQuestion(text))
        return { patch: { name, step: "aadhaar" }, replies: [say.askAadhaar(l)], events: [{ kind: "name", detail: `Name: ${name}` }] };
      return looksLikeQuestion(text) ? answer(c, l, text, ctx, d, true, m.attempts) : { patch: {}, replies: [say.badName(l)], events: [] };
    }
    case "aadhaar": {
      const n = parseAadhaar(text);
      if (n)
        return {
          patch: { aadhaarLast4: n.slice(-4), aadhaarSource: "typed", step: "bank" },
          replies: [say.aadhaarOk(l, n.slice(-4)), say.askBank(l)],
          events: [{ kind: "aadhaar", detail: `Aadhaar XXXX${n.slice(-4)} typed; check digit valid` }],
        };
      return looksLikeQuestion(text)
        ? answer(c, l, text, ctx, d, true, m.attempts)
        : { patch: {}, replies: [say.badAadhaar(l)], events: [] };
    }
    case "bank": {
      const b = parseBank(text);
      if (b) {
        const next = offer(l, ctx.shifts);
        return {
          patch: { bankAccount: b.account, ifsc: b.ifsc, ...next.patch },
          replies: next.replies,
          events: [{ kind: "bank", detail: `Bank account XXXX${b.account.slice(-4)}, IFSC ${b.ifsc}` }],
        };
      }
      return looksLikeQuestion(text) ? answer(c, l, text, ctx, d, true, m.attempts) : { patch: {}, replies: [say.badBank(l)], events: [] };
    }
    case "shift": {
      const k = parseChoice(text, c.offeredShifts.length);
      const id = k ? c.offeredShifts[k - 1] : undefined;
      if (id === undefined) {
        if (looksLikeQuestion(text)) return answer(c, l, text, ctx, d, true, m.attempts);
        return { ...offer(l, ctx.shifts), events: [] };
      }
      const shift = ctx.shifts.find((s) => s.id === id);
      const others = ctx.shifts.filter((s) => s.id !== id);
      // The shift they picked has filled up (or started) since it was listed: say so and list what is open now.
      if (!shift)
        return { ...offer(l, others, [say.shiftFull(l)]), events: [{ kind: "shift", detail: "Picked a shift that had filled up" }] };
      return {
        patch: { step: "done", status: "review" },
        replies: [say.done(l, shiftLabel(shift, l))],
        events: [{ kind: "shift", detail: `Booked ${shiftLabel(shift, "en")}` }],
        bookShift: { id: shift.id, ifFull: offer(l, others, [say.shiftFull(l)]) },
      };
    }
    default:
      return { patch: {}, replies: [prompt(c, l, ctx)], events: [] };
  }
}

/** Answers from the FAQ, then repeats the current step's question so the worker knows what to send next. */
async function answer(
  c: Candidate,
  l: Lang,
  question: string,
  ctx: AgentContext,
  d: AgentDeps,
  repeat: boolean,
  attempts: number,
): Promise<Outcome> {
  const tail = repeat ? [prompt(c, l, ctx)] : [];
  if (d.llm.enabled && ctx.faqs.length) {
    try {
      const r = await d.metrics.track("anthropic", () => d.llm.answer(question, ctx.faqs, l));
      d.metrics.llmCalls.inc({ purpose: "answer", status: "ok" });
      const known = r.faqIds.filter((id) => ctx.faqs.some((f) => f.id === id));
      if (!known.length || !r.answer.trim()) return escalate(l, `Question the agent could not answer: ${question.slice(0, 300)}`);
      return { patch: {}, replies: [r.answer.trim(), ...tail], events: [{ kind: "faq", detail: `Answered from FAQ ${known.join(", ")}` }] };
    } catch (err) {
      if (err instanceof LlmError && err.retryable && attempts < d.maxAttempts) throw new RetryLater(err.message);
      d.metrics.llmCalls.inc({ purpose: "answer", status: "failed" });
    }
  }
  const faq = matchFaq(question, ctx.faqs);
  if (!faq) return escalate(l, `Question the agent could not answer: ${question.slice(0, 300)}`);
  return {
    patch: {},
    replies: [l === "hi" ? faq.answerHi : faq.answerEn, ...tail],
    events: [{ kind: "faq", detail: `Answered from FAQ ${faq.id} (keywords)` }],
  };
}

/** Downloads the photo, keeps it for review, and reads the Aadhaar number from it with Claude when it can. */
async function readAadhaar(c: Candidate, l: Lang, m: Message, d: AgentDeps): Promise<Outcome> {
  const unread = (detail: string, document?: Outcome["document"]): Outcome => ({
    patch: {},
    replies: [say.photoUnread(l)],
    events: [{ kind: "document", detail }],
    ...(document ? { document } : {}),
  });
  const mediaId = m.mediaId;
  if (!d.whatsapp.enabled || !mediaId) return unread("Photo received; it cannot be downloaded without a WhatsApp token");
  let media: { data: Buffer; mediaType: string };
  try {
    media = await d.metrics.track("whatsapp", () => d.whatsapp.media(mediaId, d.maxMediaBytes));
  } catch (err) {
    if (err instanceof SendError && err.retryable) throw new RetryLater(err.message);
    return unread(`Photo could not be downloaded: ${err instanceof Error ? err.message : "error"}`);
  }
  const doc = (extracted: IdReading | null): Outcome["document"] => ({ mediaType: media.mediaType, data: media.data, extracted });
  const type = media.mediaType;
  if (!d.llm.enabled || !isImage(type)) return unread("Document stored for review; not read automatically", doc(null));
  let reading: IdReading;
  try {
    reading = await d.metrics.track("anthropic", () => d.llm.readId({ mediaType: type, base64: media.data.toString("base64") }));
    d.metrics.llmCalls.inc({ purpose: "read_id", status: "ok" });
  } catch (err) {
    if (err instanceof LlmError && err.retryable && m.attempts < d.maxAttempts) throw new RetryLater(err.message);
    d.metrics.llmCalls.inc({ purpose: "read_id", status: "failed" });
    return unread("Document stored; the model could not read it", doc(null));
  }
  const n = reading.docType === "aadhaar" && reading.idNumber ? parseAadhaar(reading.idNumber) : undefined;
  if (!n) return unread(`Document stored; read as ${reading.docType} without a valid Aadhaar number`, doc({ ...reading, idNumber: null }));
  const last4 = n.slice(-4);
  const mismatch = reading.name && c.name && !namesMatch(c.name, reading.name);
  return {
    patch: {
      aadhaarLast4: last4,
      aadhaarSource: "document",
      documentName: reading.name,
      step: "bank",
      ...(mismatch ? { reviewNote: `Name on Aadhaar (${reading.name}) differs from the name typed (${c.name})` } : {}),
    },
    replies: [say.aadhaarOk(l, last4), say.askBank(l)],
    // Only the last four digits are kept, in the record and in the stored reading.
    document: doc({ ...reading, idNumber: `XXXXXXXX${last4}` }),
    events: [{ kind: "aadhaar", detail: `Aadhaar XXXX${last4} read from the photo${mismatch ? "; name differs" : ""}` }],
  };
}
