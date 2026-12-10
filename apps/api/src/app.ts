import express from "express";
import type pg from "pg";
import pino from "pino";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { idempotency } from "./lib/idempotency.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { healthRoutes } from "./modules/health/routes.js";
import { AgencyRepository } from "./modules/agency/repository.js";
import { OnboardingRepository } from "./modules/onboarding/repository.js";
import { onboardingRoutes } from "./modules/onboarding/routes.js";
import { whatsappRoutes } from "./modules/whatsapp/routes.js";

export interface AppDeps {
  config: Pick<
    Config,
    | "LOG_LEVEL"
    | "RATE_LIMIT_PER_MINUTE"
    | "WEBHOOK_RATE_LIMIT_PER_MINUTE"
    | "TRUST_PROXY"
    | "CORS_ORIGINS"
    | "WHATSAPP_APP_SECRET"
    | "WHATSAPP_VERIFY_TOKEN"
  >;
  pool: pg.Pool;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
}

const WEBHOOK = "/webhooks/whatsapp";

/** Composition root: wires modules together. HTTP lives in routes, logic in the domain files, SQL in repositories. */
export function buildApp({ config, pool, metrics = createMetrics(), isShuttingDown = () => false }: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
    redact: ['req.headers["x-hub-signature-256"]'],
  });
  const keys = new ApiKeyRepository(pool);
  const authenticate = bearerAuth((k) => keys.findActiveId(k));
  const onboarding = new OnboardingRepository(pool);
  const agency = new AgencyRepository(pool);
  const once = idempotency(pool);
  // The webhook signature is over the exact bytes Meta sent, so that parser keeps them.
  const webhookJson = express.json({ limit: "256kb", verify: (req, _res, buf) => void (req.rawBody = buf) });

  app.use(healthRoutes({ metrics, isShuttingDown, ping: () => pool.query("SELECT 1") }));
  app.use(WEBHOOK, perMinute(config.WEBHOOK_RATE_LIMIT_PER_MINUTE));
  const general = perMinute(config.RATE_LIMIT_PER_MINUTE);
  app.use((req, res, next) => (req.path === WEBHOOK ? next() : general(req, res, next)));
  app.use(
    whatsappRoutes({
      agency,
      onboarding,
      metrics,
      appSecret: config.WHATSAPP_APP_SECRET,
      verifyToken: config.WHATSAPP_VERIFY_TOKEN,
      json: webhookJson,
      log: pino({ level: config.LOG_LEVEL }),
    }),
  );
  app.use(express.json({ limit: "64kb" }));
  app.use(onboardingRoutes({ repo: onboarding, agency, authenticate, idempotency: once }));
  return finish(app);
}
