import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/** Meta's `X-Hub-Signature-256`: "sha256=" + hex HMAC-SHA256 of the raw body with the app secret. Constant-time compare. */
export function verifySignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header ?? "");
  if (!m || !rawBody) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(m[1]!, "hex"));
}

const Message = z.object({
  id: z.string().min(1).max(200),
  from: z.string().regex(/^\d{6,15}$/),
  timestamp: z.string().optional(),
  type: z.string(),
  text: z.object({ body: z.string().max(4096) }).optional(),
  image: z.object({ id: z.string().max(200), mime_type: z.string().max(100) }).optional(),
  document: z.object({ id: z.string().max(200), mime_type: z.string().max(100) }).optional(),
});

/** The parts of a WhatsApp Cloud API webhook we use; delivery statuses and other fields are ignored. */
export const WebhookPayload = z.object({
  object: z.string(),
  entry: z
    .array(
      z.object({
        changes: z.array(
          z.object({
            value: z.object({
              metadata: z.object({ phone_number_id: z.string().min(1).max(64) }).optional(),
              messages: z.array(Message).max(100).optional(),
            }),
          }),
        ),
      }),
    )
    .max(100),
});

export interface Inbound {
  phoneNumberId: string;
  messageId: string;
  from: string;
  kind: "text" | "image" | "document" | "other";
  /** Null for a photo, voice note or anything else without text. */
  text: string | null;
  /** WhatsApp's media id for a photo or document, to download with the access token. */
  mediaId: string | null;
  mediaType: string | null;
}

/** Flattens a webhook into the messages it carries. */
export function inboundMessages(p: z.infer<typeof WebhookPayload>): Inbound[] {
  return p.entry.flatMap((e) =>
    e.changes.flatMap(({ value: { metadata, messages } }) =>
      metadata
        ? (messages ?? []).map((m): Inbound => {
            const media = m.type === "image" ? m.image : m.type === "document" ? m.document : undefined;
            const text = m.type === "text" ? m.text?.body.trim() || null : null;
            return {
              phoneNumberId: metadata.phone_number_id,
              messageId: m.id,
              from: m.from,
              kind: text ? "text" : media ? (m.type === "image" ? "image" : "document") : "other",
              text,
              mediaId: media?.id ?? null,
              mediaType: media?.mime_type ?? null,
            };
          })
        : [],
    ),
  );
}
