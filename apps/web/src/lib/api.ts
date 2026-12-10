import { z } from "zod";

const Env = z.object({
  API_URL: z.string().url().default("http://localhost:3000"),
  /** The team's API key. Read only on the server: pages and server actions call the API, the browser never does. */
  WEB_API_KEY: z.string().min(1).optional(),
});
const env = () => Env.parse({ API_URL: process.env.API_URL || undefined, WEB_API_KEY: process.env.WEB_API_KEY || undefined });

export const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const Step = z.enum(["language", "name", "aadhaar", "bank", "shift", "done"]);
export const Status = z.enum(["onboarding", "needs_human", "review", "approved", "rejected"]);
export type Status = z.infer<typeof Status>;

const ShiftRef = z.object({ id: z.number(), site: z.string(), startsAt: z.string() });
export const WorkerSummarySchema = z.object({
  id: z.number(),
  phone: z.string(),
  name: z.string().nullable(),
  language: z.enum(["en", "hi"]).nullable(),
  step: Step,
  status: Status,
  escalation: z.string().nullable(),
  shift: ShiftRef.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WorkerSummary = z.infer<typeof WorkerSummarySchema>;
export const WorkerListSchema = z.object({ candidates: z.array(WorkerSummarySchema) });

export const WorkerSchema = WorkerSummarySchema.extend({
  aadhaar: z.string().nullable(),
  aadhaarSource: z.enum(["document", "typed"]).nullable(),
  documentName: z.string().nullable(),
  bankAccount: z.string().nullable(),
  ifsc: z.string().nullable(),
  reviewNote: z.string().nullable(),
  documents: z.array(
    z.object({
      id: z.number(),
      mediaType: z.string(),
      sizeBytes: z.number(),
      extracted: z.object({ docType: z.string(), name: z.string().nullable(), idNumber: z.string().nullable() }).nullable(),
      createdAt: z.string(),
    }),
  ),
  events: z.array(z.object({ kind: z.string(), detail: z.string(), actor: z.string(), at: z.string() })),
  conversation: z.array(z.object({ direction: z.enum(["in", "out"]), text: z.string(), status: z.string().nullable(), at: z.string() })),
});

export const ShiftSchema = z.object({
  id: z.number(),
  site: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  slots: z.number(),
  booked: z.number(),
});
export const ShiftListSchema = z.object({ shifts: z.array(ShiftSchema) });
export const FaqListSchema = z.object({
  faqs: z.array(
    z.object({ id: z.number(), question: z.string(), answerEn: z.string(), answerHi: z.string(), keywords: z.array(z.string()) }),
  ),
});
export const AgencySchema = z.object({ name: z.string().nullable(), waPhoneNumberId: z.string().nullable() });

export const DashboardSchema = z.object({
  statuses: z.record(Status, z.number()),
  steps: z.record(Step.exclude(["done"]), z.number()),
  escalations: z.array(WorkerSummarySchema),
  shifts: z.array(ShiftSchema),
  medianMinutesToFinish: z.number().nullable(),
  finished: z.number(),
});

const ErrorBody = z.object({
  error: z.string(),
  issues: z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string())) }).optional(),
});

export class NotConfigured extends Error {}
export const configured = () => Boolean(env().WEB_API_KEY);

async function call(path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  const { API_URL, WEB_API_KEY } = env();
  if (!WEB_API_KEY) throw new NotConfigured("WEB_API_KEY is not set");
  return fetchImpl(new URL(path, API_URL), {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
    headers: { authorization: `Bearer ${WEB_API_KEY}`, "content-type": "application/json", ...init.headers },
  });
}

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(path: string, schema: z.ZodType<T>, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  const res = await call(path, {}, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}

/** Server-side POST for server actions. A 4xx comes back as its message so the form can show it; 5xx throws. */
/** Server-side fetch of a worker's document bytes, for the console's own document route. */
export async function apiRaw(path: string, fetchImpl: typeof fetch = fetch): Promise<Response> {
  return call(path, {}, fetchImpl);
}

export async function apiPost(
  path: string,
  body: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  return send("POST", path, body, fetchImpl);
}

export function apiPut(path: string, body: unknown, fetchImpl: typeof fetch = fetch) {
  return send("PUT", path, body, fetchImpl);
}

export function apiDelete(path: string, fetchImpl: typeof fetch = fetch) {
  return send("DELETE", path, undefined, fetchImpl);
}

async function send(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const res = await call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, fetchImpl);
  if (res.ok) return { ok: true, data: res.status === 204 ? null : await res.json() };
  if (res.status >= 500) throw new Error(`API ${res.status} for ${path}`);
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: `Request failed (${res.status})` };
  // A validation 400 names the fields at fault, e.g. "mobile: Invalid".
  const { error, issues } = parsed.data;
  const details = [...(issues?.formErrors ?? []), ...Object.entries(issues?.fieldErrors ?? {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`)];
  return { ok: false, error: details.length ? details.join("; ") : error };
}
