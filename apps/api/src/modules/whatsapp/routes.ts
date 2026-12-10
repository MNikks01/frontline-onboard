import { Router, type RequestHandler } from "express";
import type { Metrics } from "../../lib/metrics.js";
import type { AgencyRepository } from "../agency/repository.js";
import type { OnboardingRepository } from "../onboarding/repository.js";
import { inboundMessages, verifySignature, WebhookPayload } from "./webhook.js";

export interface WhatsAppRouteDeps {
  agency: AgencyRepository;
  onboarding: OnboardingRepository;
  metrics: Metrics;
  /** Unset: the webhook answers 503, so nothing unsigned is ever accepted. */
  appSecret?: string | undefined;
  verifyToken?: string | undefined;
  json: RequestHandler;
  log: { warn(obj: object, msg: string): void };
}

/**
 * The WhatsApp Cloud API webhook. GET is Meta's subscription handshake. POST must carry a valid signature; each
 * message is queued for the onboarding agent and the webhook answers at once. Meta retries anything but a quick 200,
 * and retries are dropped by message id.
 */
export function whatsappRoutes(d: WhatsAppRouteDeps): Router {
  const router = Router();

  router.get("/webhooks/whatsapp", (req, res) => {
    const { "hub.mode": mode, "hub.verify_token": token, "hub.challenge": challenge } = req.query;
    if (!d.verifyToken) return void res.status(503).json({ error: "WhatsApp is not configured" });
    if (mode !== "subscribe" || token !== d.verifyToken || typeof challenge !== "string" || !/^[\w-]{1,200}$/.test(challenge))
      return void res.status(403).json({ error: "Verification failed" });
    res.type("text/plain").send(challenge);
  });

  router.post("/webhooks/whatsapp", d.json, async (req, res) => {
    if (!d.appSecret) return void res.status(503).json({ error: "WhatsApp is not configured" });
    if (!verifySignature(req.rawBody, req.header("x-hub-signature-256"), d.appSecret))
      return void res.status(401).json({ error: "Invalid signature" });
    const parsed = WebhookPayload.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: "Unrecognised payload" });
    let queued = 0;
    for (const m of inboundMessages(parsed.data)) {
      const owner = await d.agency.ownerOfNumber(m.phoneNumberId);
      if (owner === undefined) {
        d.log.warn({ phoneNumberId: m.phoneNumberId }, "WhatsApp message for a number no agency uses");
        continue;
      }
      const r = await d.onboarding.receive(owner, m);
      d.metrics.whatsapp.inc({ direction: "in", status: r.duplicate ? "duplicate" : "received" });
      if (!r.duplicate) queued++;
    }
    res.json({ queued });
  });

  return router;
}
