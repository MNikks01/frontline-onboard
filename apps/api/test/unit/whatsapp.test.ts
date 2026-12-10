import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createMetrics } from "../../src/lib/metrics.js";
import { CloudWhatsApp, noWhatsApp } from "../../src/modules/whatsapp/client.js";
import type { OutboxRepository, OutMessage } from "../../src/modules/whatsapp/outbox.js";
import { sendMessage, type SendDeps } from "../../src/modules/whatsapp/sender.js";
import { inboundMessages, verifySignature, WebhookPayload } from "../../src/modules/whatsapp/webhook.js";

const SECRET = "app-secret-123";
const sign = (body: Buffer) => `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

describe("webhook signature", () => {
  const body = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');
  it("accepts Meta's signature over the raw body only", () => {
    expect(verifySignature(body, sign(body), SECRET)).toBe(true);
    expect(verifySignature(Buffer.from(`${body.toString()} `), sign(body), SECRET)).toBe(false);
    expect(verifySignature(body, sign(body), "other-secret")).toBe(false);
    expect(verifySignature(body, "sha256=abc", SECRET)).toBe(false);
    expect(verifySignature(body, undefined, SECRET)).toBe(false);
    expect(verifySignature(undefined, sign(body), SECRET)).toBe(false);
  });
});

describe("webhook payload", () => {
  it("flattens text and non-text messages and ignores status updates", () => {
    const p = WebhookPayload.parse({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: "1001" },
                messages: [
                  { id: "wamid.1", from: "919876543210", type: "text", text: { body: "  Tap leaking  " } },
                  { id: "wamid.2", from: "919876543210", type: "image", image: { id: "media-9", mime_type: "image/jpeg" } },
                  { id: "wamid.3", from: "919876543210", type: "audio" },
                ],
              },
            },
            { value: { metadata: { phone_number_id: "1001" }, statuses: [{ id: "wamid.0", status: "read" }] } },
          ],
        },
      ],
    });
    expect(inboundMessages(p)).toEqual([
      {
        phoneNumberId: "1001",
        messageId: "wamid.1",
        from: "919876543210",
        kind: "text",
        text: "Tap leaking",
        mediaId: null,
        mediaType: null,
      },
      {
        phoneNumberId: "1001",
        messageId: "wamid.2",
        from: "919876543210",
        kind: "image",
        text: null,
        mediaId: "media-9",
        mediaType: "image/jpeg",
      },
      { phoneNumberId: "1001", messageId: "wamid.3", from: "919876543210", kind: "other", text: null, mediaId: null, mediaType: null },
    ]);
  });
});

describe("sending", () => {
  const msg: OutMessage = { id: 1, attempts: 1, to: "919876543210", body: "hi", phoneNumberId: "1001" };
  const record = () => {
    const calls: unknown[][] = [];
    const outbox = {
      done: (...a: unknown[]) => Promise.resolve(void calls.push(["done", ...a])),
      retry: (...a: unknown[]) => Promise.resolve(void calls.push(["retry", ...a])),
    } satisfies Pick<OutboxRepository, "done" | "retry">;
    return { calls, outbox };
  };
  const cloud = (status: number, json: unknown = { messages: [{ id: "wamid.out" }] }) => {
    const seen: { url: string; body: string; init: RequestInit }[] = [];
    const client = new CloudWhatsApp("token", {
      apiVersion: "v23.0",
      timeoutMs: 1000,
      fetch: (url, init) => {
        seen.push({
          url: typeof url === "string" ? url : url instanceof URL ? url.href : url.url,
          body: typeof init?.body === "string" ? init.body : "",
          init: init ?? {},
        });
        return Promise.resolve(new Response(JSON.stringify(json), { status }));
      },
    });
    return { client, seen };
  };
  const deps = (over: Pick<SendDeps, "outbox" | "whatsapp">): SendDeps => ({
    metrics: createMetrics(),
    log: { error() {} },
    maxAttempts: 3,
    random: () => 0,
    ...over,
  });

  it("sends a text message and records Meta's id", async () => {
    const { calls, outbox } = record();
    const { client, seen } = cloud(200);
    await sendMessage(msg, deps({ outbox, whatsapp: client }));
    expect(seen[0]!.url).toBe("https://graph.facebook.com/v23.0/1001/messages");
    expect(JSON.parse(seen[0]!.body)).toMatchObject({ messaging_product: "whatsapp", to: "919876543210", text: { body: "hi" } });
    expect(seen[0]!.init.redirect).toBe("error");
    expect(calls).toEqual([["done", 1, "sent", { providerId: "wamid.out" }]]);
  });

  it("downloads media only from Meta's CDN, within the size cap", async () => {
    const client = (info: object, body = "jpeg-bytes") =>
      new CloudWhatsApp("token", {
        apiVersion: "v23.0",
        timeoutMs: 1000,
        fetch: (url) => {
          const u = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
          return Promise.resolve(new Response(u.includes("/v23.0/") ? JSON.stringify(info) : body, { status: 200 }));
        },
      });
    const ok = await client({ url: "https://lookaside.fbsbx.com/x", mime_type: "image/jpeg", file_size: 10 }).media("m1", 100);
    expect(ok).toEqual({ data: Buffer.from("jpeg-bytes"), mediaType: "image/jpeg" });
    await expect(client({ url: "https://evil.example/x", mime_type: "image/jpeg" }).media("m1", 100)).rejects.toThrow(/Meta's CDN/);
    await expect(client({ url: "http://lookaside.fbsbx.com/x", mime_type: "image/jpeg" }).media("m1", 100)).rejects.toThrow(/Meta's CDN/);
    await expect(
      client({ url: "https://lookaside.fbsbx.com/x", mime_type: "image/jpeg", file_size: 500 }).media("m1", 100),
    ).rejects.toThrow(/over 100/);
    await expect(
      client({ url: "https://lookaside.fbsbx.com/x", mime_type: "image/jpeg" }, "x".repeat(200)).media("m1", 100),
    ).rejects.toThrow(/over 100/);
  });

  it("retries 429 and 5xx with backoff, fails 4xx for good, and skips without a token or number", async () => {
    let r = record();
    await sendMessage(msg, deps({ outbox: r.outbox, whatsapp: cloud(503).client }));
    expect(r.calls[0]!.slice(0, 2)).toEqual(["retry", 1]);
    r = record();
    await sendMessage({ ...msg, attempts: 3 }, deps({ outbox: r.outbox, whatsapp: cloud(429).client }));
    expect(r.calls[0]!.slice(0, 3)).toEqual(["done", 1, "failed"]);
    r = record();
    await sendMessage(msg, deps({ outbox: r.outbox, whatsapp: cloud(400).client }));
    expect(r.calls[0]).toEqual(["done", 1, "failed", { error: "WhatsApp API returned 400" }]);
    r = record();
    await sendMessage(msg, deps({ outbox: r.outbox, whatsapp: noWhatsApp }));
    expect(r.calls[0]!.slice(0, 3)).toEqual(["done", 1, "skipped"]);
    r = record();
    await sendMessage({ ...msg, phoneNumberId: null }, deps({ outbox: r.outbox, whatsapp: cloud(200).client }));
    expect(r.calls[0]!.slice(0, 3)).toEqual(["done", 1, "skipped"]);
  });
});
