import { Router, type RequestHandler } from "express";
import { IdParams, isUniqueViolation, PageQuery } from "../../lib/params.js";
import type { AgencyRepository } from "../agency/repository.js";
import { say, type Lang, type Step } from "./domain.js";
import type { OnboardingRepository } from "./repository.js";
import { AgencyIn, CandidateQuery, DecisionIn, FaqIn, ReplyIn, ResolveIn, ShiftIn, ShiftQuery } from "./schemas.js";

export interface OnboardingRouteDeps {
  repo: OnboardingRepository;
  agency: AgencyRepository;
  authenticate: RequestHandler;
  idempotency: RequestHandler;
}

/** What the agent says when a person hands a conversation back: the question for the step the worker is on. */
const RESUME: Record<Step, (l: Lang) => string> = {
  language: () => say.pickLanguage(),
  name: say.askName,
  aadhaar: say.askAadhaar,
  bank: say.askBank,
  shift: (l) => (l === "hi" ? "अपनी शिफ्ट का नंबर भेजें।" : "Please send the number of the shift you want."),
  done: say.inReview,
};
const resume = ({ step, language }: { step: Step; language: Lang | null }) => RESUME[step](language ?? "en");

/** Only these are served as themselves; anything else a worker sent is downloaded, never rendered. */
const VIEWABLE = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

/** The agency's console API: setup (number, FAQ, shifts), the worker list, documents, replies and decisions. */
export function onboardingRoutes({ repo, agency, authenticate, idempotency }: OnboardingRouteDeps): Router {
  const router = Router();
  const owner = (res: { locals: { apiKeyId?: number } }) => res.locals.apiKeyId!;

  router.get("/v1/agency", authenticate, async (_req, res) => {
    res.json((await agency.get(owner(res))) ?? { name: null, waPhoneNumberId: null });
  });
  router.put("/v1/agency", authenticate, async (req, res) => {
    const a = AgencyIn.parse(req.body);
    try {
      await agency.put(owner(res), a);
    } catch (err) {
      if (isUniqueViolation(err)) return void res.status(409).json({ error: "Another agency uses that WhatsApp number" });
      throw err;
    }
    res.json(a);
  });

  router.get("/v1/faqs", authenticate, async (_req, res) => {
    res.json({ faqs: await repo.faqs(owner(res)) });
  });
  router.post("/v1/faqs", authenticate, idempotency, async (req, res) => {
    res.status(201).json(await agency.addFaq(owner(res), FaqIn.parse(req.body)));
  });
  router.delete("/v1/faqs/:id", authenticate, async (req, res) => {
    if (!(await agency.deleteFaq(owner(res), IdParams.parse(req.params).id))) return void res.status(404).json({ error: "Not found" });
    res.status(204).end();
  });

  router.get("/v1/shifts", authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    res.json({ ...page, shifts: await agency.shifts(owner(res), ShiftQuery.parse(req.query).upcoming, page.limit, page.offset) });
  });
  router.post("/v1/shifts", authenticate, idempotency, async (req, res) => {
    res.status(201).json(await agency.addShift(owner(res), ShiftIn.parse(req.body)));
  });

  router.get("/v1/candidates", authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    res.json({ ...page, candidates: await repo.list(owner(res), CandidateQuery.parse(req.query), page) });
  });
  router.get("/v1/candidates/:id", authenticate, async (req, res) => {
    const c = await repo.get(owner(res), IdParams.parse(req.params).id);
    if (!c) return void res.status(404).json({ error: "Not found" });
    res.json(c);
  });
  router.post("/v1/candidates/:id/reply", authenticate, async (req, res) => {
    const r = ReplyIn.parse(req.body);
    if (!(await repo.reply(owner(res), IdParams.parse(req.params).id, r.text, r.by)))
      return void res.status(404).json({ error: "Not found" });
    res.status(204).end();
  });
  router.post("/v1/candidates/:id/resolve", authenticate, async (req, res) => {
    const r = await repo.resolve(owner(res), IdParams.parse(req.params).id, ResolveIn.parse(req.body).by, resume);
    if (r === "not_found") return void res.status(404).json({ error: "Not found" });
    if (r === "not_escalated") return void res.status(409).json({ error: "This worker is not waiting for a person" });
    res.status(204).end();
  });
  router.post("/v1/candidates/:id/decision", authenticate, async (req, res) => {
    const r = await repo.decide(owner(res), IdParams.parse(req.params).id, DecisionIn.parse(req.body));
    if (r === "not_found") return void res.status(404).json({ error: "Not found" });
    if (r === "not_in_review") return void res.status(409).json({ error: "This worker has not finished onboarding" });
    res.status(204).end();
  });

  router.get("/v1/documents/:id", authenticate, async (req, res) => {
    const doc = await repo.document(owner(res), IdParams.parse(req.params).id);
    if (!doc) return void res.status(404).json({ error: "Not found" });
    // Identity documents: never cached, never sniffed into something executable.
    const viewable = VIEWABLE.has(doc.mediaType);
    res
      .set({
        "content-type": viewable ? doc.mediaType : "application/octet-stream",
        "content-disposition": viewable ? "inline" : "attachment",
        "cache-control": "no-store",
      })
      .send(doc.data);
  });

  router.get("/v1/dashboard", authenticate, async (_req, res) => {
    res.json(await repo.dashboard(owner(res)));
  });

  return router;
}
