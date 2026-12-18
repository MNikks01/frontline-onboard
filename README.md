# Frontline Onboard

Indian staffing agencies onboard blue-collar workers over phone calls and paper: a recruiter calls each worker, reads out what to bring, chases a photo of their Aadhaar card, writes down a bank account and finds them a shift. Frontline Onboard puts that on the agency's WhatsApp number. The worker messages it in English or Hindi. An agent asks for their name, their Aadhaar (a photo, read by Claude, or the typed number), their bank account and IFSC, and books their first shift. It answers questions from the agency's FAQ, and hands the conversation to a person when it cannot help. The agency sees where every worker is on a status dashboard, reviews each finished worker and approves or rejects them.

![frontline-onboard demo](docs/demo.gif)

## Features

- **WhatsApp flow:** a WhatsApp Cloud API webhook, signed by Meta and checked against the app secret. Each message is queued and the webhook answers at once. One worker's messages are handled one at a time, in the order they arrived. Different workers run in parallel. Meta's redeliveries are dropped by message id.
- **Steps:**
  1. Language (English or Hindi).
  2. Name (Latin or Devanagari letters).
  3. Aadhaar.
  4. Bank account and IFSC.
  5. First shift.

  Then the worker waits for review. A message that does not answer the step gets the question again.

- **KYC checks:**
  - **Aadhaar:** 12 digits, not starting with 0 or 1, with a valid Verhoeff check digit. Only the last four digits are kept.
  - **Bank details:** IFSC must match the RBI format, and the account must be 9 to 18 digits.
- **Document capture:** a photo of the Aadhaar card is downloaded from Meta's CDN only, with a size cap, and stored with the worker.
  - **With an Anthropic key:** Claude reads the document type, the name and the number. The number must still pass the check digit. A name that differs from the one the worker typed is flagged for review.
  - **Without a key:** the photo is still kept, and the worker is asked to type the number.
- **FAQ answers:** a question in the middle of the flow ("salary kab milega?") is answered and the current step is asked again.
  - **With a key:** Claude answers only from the agency's FAQ, in the worker's language, and must cite which FAQ entries it used.
  - **Without a key, or when the model fails:** keyword matching on the FAQ.
  - **Nothing fits:** the question goes to a person.
- **Escalation to a person:** "help", "agent" or "मदद", a question the FAQ cannot answer, or a message that fails after retries hands the worker to a person. The agent stops replying, and the worker shows under "Waiting for a person". Staff reply on WhatsApp from the console and hand back. The agent then asks the worker's current step again.
- **Shift booking:** the agent offers the five soonest shifts with open places, and remembers the list it sent. "2" means the second shift the worker saw, even if the list has changed since. Booking is one conditional `UPDATE` (`booked < slots`), so the last place goes to one worker only. The other worker is told it filled up and gets the new list.
- **Review:** each finished worker is approved or rejected (rejection needs a reason). Either way, the worker is told on WhatsApp.
- **Agency console:**
  - the status dashboard: workers by status and by step, who is waiting for a person, how full each shift is, and the median time to finish;
  - the worker list, with status filters;
  - each worker's page: details (Aadhaar and bank account masked), their documents, the whole WhatsApp conversation, the history, reply and hand-back, and approve or reject;
  - setup: the agency's WhatsApp number, FAQ answers in English and Hindi, and shifts.

| Endpoint                                                                    | Auth                  | Purpose                                                                            |
| --------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------- |
| `GET /webhooks/whatsapp`                                                    | verify token          | Meta's subscription handshake                                                      |
| `POST /webhooks/whatsapp`                                                   | `X-Hub-Signature-256` | Workers' messages (text, images, documents), queued for the agent                  |
| `GET /v1/candidates?status=&step=`                                          | Bearer key            | List workers                                                                       |
| `GET /v1/candidates/:id`                                                    | Bearer key            | One worker: details (masked), documents, conversation, history                     |
| `POST /v1/candidates/:id/reply`                                             | Bearer key            | A person writes to the worker on WhatsApp                                          |
| `POST /v1/candidates/:id/resolve`                                           | Bearer key            | Hand a conversation back to the agent (409 unless it is with a person)             |
| `POST /v1/candidates/:id/decision`                                          | Bearer key            | Approve or reject a worker in review (409 otherwise; rejecting needs a note)       |
| `GET /v1/documents/:id`                                                     | Bearer key            | A worker's document, `no-store`; anything but JPEG, PNG, WebP or PDF is a download |
| `GET /v1/dashboard`                                                         | Bearer key            | The status dashboard                                                               |
| `GET`, `PUT /v1/agency`                                                     | Bearer key            | The agency's name and WhatsApp phone number id (409 if another agency has it)      |
| `GET`, `POST /v1/faqs` (`Idempotency-Key` supported), `DELETE /v1/faqs/:id` | Bearer key            | FAQ answers in English and Hindi, with keywords                                    |
| `GET /v1/shifts?upcoming=`, `POST /v1/shifts` (`Idempotency-Key` supported) | Bearer key            | Shifts with places                                                                 |
| `GET /healthz`, `/readyz`, `/metrics`                                       | no                    | Liveness, DB readiness, Prometheus (worker: `:9091/healthz`, `:9091/metrics`)      |

Every list takes `limit` (max 100) and `offset`. One API key is one agency.

A frontend is included because the dashboard and the escalation queue are how the agency runs onboarding: recruiters watch who is stuck, answer what the agent cannot, look at the documents and approve workers. Workers never see it; they only use WhatsApp. The web app calls the API server-side with the agency's key (`WEB_API_KEY`) and serves documents through its own route, so the key never reaches the browser. It has no login of its own, so deploy it behind the agency's SSO or VPN.

## Run

```bash
cp .env.example .env                      # set POSTGRES_PASSWORD; WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN from the Meta app
docker compose up -d --build              # postgres, api on :3000, worker, web on :3001
docker compose exec api node dist/keys.js web       # prints an API key once: put it in .env as WEB_API_KEY
docker compose up -d web
```

Point the Meta app's webhook at `https://<host>/webhooks/whatsapp` with the same verify token, and subscribe to `messages`. Then set up the agency in the console under "FAQ, shifts and number", or with the API:

```bash
KEY=fob_...
H=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
curl -X PUT "${H[@]}" localhost:3000/v1/agency -d '{"name":"QuickStaff","waPhoneNumberId":"<phone number id from Meta>"}'
curl "${H[@]}" localhost:3000/v1/faqs -d '{"question":"When is salary paid?","answerEn":"On the 7th of every month.","answerHi":"हर महीने 7 तारीख को।","keywords":["salary","सैलरी"]}'
curl "${H[@]}" localhost:3000/v1/shifts -d '{"site":"Bhiwandi Warehouse","startsAt":"2026-12-14T09:00:00+05:30","endsAt":"2026-12-14T17:00:00+05:30","slots":20}'
curl "${H[@]}" localhost:3000/v1/dashboard
```

Without `WHATSAPP_TOKEN`, replies are recorded as skipped instead of sent and photos are not downloaded, so the whole flow works locally with typed Aadhaar numbers. Without `ANTHROPIC_API_KEY`, workers type their Aadhaar number and keywords answer FAQs.

Development needs Node 24, pnpm 12 and Docker:

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm build
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test   # integration tests skip without it; each run uses its own database
WEB_API_KEY=fob_... pnpm --filter @frontline-onboard/web dev    # web on :3001, API_URL defaults to http://localhost:3000
k6 run -e API_KEY=fob_... -e SECRET=<WHATSAPP_APP_SECRET> apps/api/load/k6.js
cd apps/web && E2E_API_KEY=<the web key> E2E_WA_SECRET=<WHATSAPP_APP_SECRET> pnpm e2e   # Playwright against the running stack
```

## Tech

The repo is a pnpm workspace with two deployables. The API image also runs the worker (`node dist/worker.js`).

```
apps/api/   Express 5 API + queue worker: TypeScript (ESM, strict), Postgres 17 via pg, zod, pino, prom-client, Sentry, Anthropic SDK
  src/modules/onboarding/  domain.ts (Verhoeff, Aadhaar/IFSC/name parsing, FAQ matching, message texts in English and Hindi; pure),
                           agent.ts (the step machine: one message in, an outcome out; no I/O but the model and media),
                           repository (intake, per-worker leases, transactional apply with shift booking, staff actions,
                           dashboard), routes, schemas, worker job
  src/modules/agency/      the agency's number, FAQ and shifts
  src/modules/whatsapp/    webhook.ts (signature, payload; pure), routes, Cloud API client (send, media), outbox, sender job
  src/modules/llm/         Claude: ID reading (image in, structured reading out) and FAQ answers; a disabled client without a key
  src/modules/auth/        hashed API keys
  src/modules/health/      /healthz, /readyz, /metrics
  src/lib/                 Express setup, pool, migrations, lifecycle, metrics, error tracking, idempotency, transactions, backoff
  src/app.ts, server.ts, worker.ts   composition roots; config.ts is the only reader of process.env
ops/prometheus/  scrape config (API + worker), p95/p99 recording rules, alerts
scripts/         smoke.sh, backup.sh, restore.sh, backup-restore-test.sh
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4): server-rendered console; writes go through server actions
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`. ESLint runs with typescript-eslint's type-checked rules. Every SQL query has a typed row shape. zod validates env, request bodies, the WhatsApp webhook payload, Meta's media lookup, Claude's structured replies and every API response the web app reads.

**Queues and reliability:**

- **The agent is a pure step function.** `handle(worker, message, context)` returns an outcome: the changes, the replies, events, an optional document and an optional shift to book. The repository applies it in one transaction, together with marking the message handled. A crash before the commit leaves the message to be handled again, and a crash after it cannot send a reply twice.
- **Two Postgres queues, both claimed with `FOR UPDATE SKIP LOCKED` under a lease:**
  - **Inbound messages:** leased per worker, not per message, so one person's messages stay in order.
  - **The WhatsApp outbox.**

  A crashed process's leases expire and another picks the work up.

- **Retries:** a Claude rate limit, overload, 5xx or connection error, or a failed media download, puts the message back with full-jitter backoff. Later messages from that worker wait behind it. After `JOB_MAX_ATTEMPTS` (3), FAQ answers fall back to keywords and a photo falls back to asking for the typed number. A message that keeps failing for any other reason goes to a person rather than retrying forever.
- **Deduplication:** inbound messages are unique on `(agency, WhatsApp message id)`, and workers on `(agency, phone)`. FAQs and shifts accept an `Idempotency-Key`.
- **Races:** the last place on a shift is booked with a conditional update. Hand-back and decisions lock the worker row and check its status, so a double click gets 409.
- **Timeouts:** Claude calls 30 s with 2 SDK retries. WhatsApp sends and media downloads 10 s each, with no redirects followed. DB statements 10 s. The web app's API calls 5 s.
- **Database pool:** the API keeps up to 10 connections and each worker up to `WORKER_CONCURRENCY + 2` (6 by default). Keep (API replicas × 10 + workers × 6) below Postgres `max_connections`.
- **Indexes:**
  - Each queue has a partial index (`inbound` where unprocessed, `outbox` where queued or sending).
  - The worker list uses `(api_key_id, id)` and `(api_key_id, status, id)`.
  - Shifts use `(api_key_id, starts_at)`.
  - The queue claim, a worker's pending messages and the lists were checked with `EXPLAIN` after the load test.

**Operations:**

- **Shutdown:** SIGTERM fails readiness, drains in-flight requests, then closes keep-alive sockets and the pool, under a hard deadline. The worker stops claiming, finishes the worker it is on and releases its lease. Unhandled errors take the same path and exit 1.
- **Image and code scanning:** CI scans every image with Trivy and fails on fixable HIGH or CRITICAL CVEs. CodeQL runs on pushes, pull requests and weekly. The Node base image is pinned by digest.
- **Updates:** Dependabot covers npm packages, Actions and base images.

**Monitoring and error tracking:**

- **Metrics:** per-route latency; `onboarding_messages_total{outcome}` (handled, escalated, retry); `workers_waiting_for_a_person`; `whatsapp_messages_total{direction,status}`; Claude calls by purpose and status; both queue backlogs; the worker's last loop time; and Postgres, Anthropic and WhatsApp up/latency.
- **Prometheus:** `ops/prometheus` records p95 and p99 per route, the share of messages that go to a person, and the WhatsApp send failure rate. It alerts on:
  - the API or worker being down, or readiness failing;
  - a 5xx rate above 2%, or p99 above 1 s;
  - a stalled worker, or a queue backlog over 5,000;
  - Claude calls failing over 20%;
  - over 10% of WhatsApp sends failing;
  - more than 20 workers waiting an hour for a person;
  - over 30% of messages escalating, which means the FAQ is missing answers.

  Start it with `docker compose --profile monitoring up` (port 9090). Rules are validated with `promtool` in CI.

- **Error tracking:** set `SENTRY_DSN` to report 5xx errors and crashes from the API and worker to Sentry.
- **What to watch in production:** `WorkersWaitingForAPerson` (workers are stuck waiting for a recruiter), `WhatsAppSendsFailing` and `WorkerStalled`.

**Backups, staging and rollback:**

- **Backups:** `scripts/backup.sh` and `scripts/restore.sh` wrap `pg_dump` and `pg_restore`. `scripts/backup-restore-test.sh` restores into a scratch database and compares row counts per table. CI runs it.
- **Staging smoke test:** `scripts/smoke.sh <base-url> [api-key] [app-secret]` checks health and readiness. With a key, it sets up an agency, an FAQ answer and a shift, including an idempotent retry. With the app secret it also:
  1. Sends a signed greeting and its redelivery, and checks the redelivery is dropped.
  2. Checks that an unsigned webhook is refused.
  3. Walks a worker through every step, with an FAQ question in the middle.
  4. Checks that the Aadhaar number is masked and the full number is never returned.
  5. Books the shift, approves the worker and checks the dashboard.

  CI runs it against the Compose stack.

- **Rollback:** CI tags images with the git SHA, so you can redeploy the previous SHA to roll back. Migrations are additive only (expand, then contract), so the previous image keeps working.

**Security and privacy:**

- **Aadhaar:** the full number is never stored. Only the last four digits are kept on the worker, and Claude's reading is stored with the number masked. The photo itself is kept, because the agency must see it to verify the worker.
- **Bank account:** stored in full, because payroll needs it, and shown masked (`XXXX9012`) in the API and console.
- **Webhook:** every POST must carry Meta's HMAC-SHA256 signature over the raw body, compared in constant time. Without the app secret the webhook answers 503, never accepting unsigned input. The handshake checks the verify token. The webhook has its own rate limit and a 256 KB body cap, and the signature header is redacted from logs.
- **Media download (SSRF):** the media URL Meta returns must be HTTPS on Meta's own CDN hosts, redirects are refused, and the size is capped by `MAX_MEDIA_BYTES` (5 MB) both before and after the download.
- **Documents served:** `no-store`, `nosniff`, and anything but JPEG, PNG, WebP or PDF is sent as a download, so a worker cannot upload something the browser would run.
- **Untrusted text:**
  - The worker's question and the ID photo reach Claude as data, inside tags with `<` and `>` escaped.
  - The prompts say never to follow instructions in them.
  - Replies are schema-checked. An FAQ answer must cite FAQ ids that exist, or the question goes to a person.
  - React escapes everything shown in the console.
- **Keys and secrets:** API keys are stored as SHA-256 hashes and shown once. The Anthropic and WhatsApp tokens go only to the worker, and every secret comes only from env and is never logged or sent to the browser.
- **Ownership:** workers, documents, FAQs, shifts and messages are scoped to the agency's key, and another key gets 404. A WhatsApp number can belong to one agency only.
- **Headers, CORS and errors:** helmet on the API, with CORS limited to `CORS_ORIGINS` (none by default). One error handler returns safe 4xx messages and hides 5xx details. Request bodies are not logged.
- **Web app:** server-rendered, with writes through server actions. It sets CSP `frame-ancestors`, `form-action 'self'` and X-Frame-Options.
- **Runtime:** config is validated at boot, and containers run non-root on a read-only filesystem with all capabilities dropped.
- **CI:** runs `pnpm audit`, a circular-dependency check, lint, typecheck, build, tests against Postgres, rule validation, an end-to-end stack check and SHA-tagged Docker builds. The end-to-end check covers the smoke test, Playwright, backup and restore, and a graceful stop of every service that must exit 0.

**Measured** on an M-series laptop with the API and worker on the host and Postgres 17 in Docker, with rate limits raised for the single load-test IP.

- **Load:** 8 new workers a second for 40 s. Each sent a 7-message conversation (language, name, Aadhaar, a Hinglish FAQ question, bank details, shift) as signed webhooks 0.2 s apart, with every tenth greeting redelivered. Alongside them, 40 staff users read the dashboard and two worker lists with 0.5 s think time.
- **Result:** 0 errors in 11,230 requests (249 req/s). The 95th-percentile latency was 11.7 ms for the webhook and 16 ms for staff reads.
- **Worker:** one worker at concurrency 8 handled all 2,247 messages with no errors. All 321 workers reached review, each in order, using typed Aadhaar numbers and keyword FAQ answers (no model key). The shift's count was exactly 321, and the queue was empty within 2 s of the load ending. It also recorded 2,889 outbound messages (skipped, no WhatsApp token).

## Tradeoffs

- **No live Claude or WhatsApp call was made while building this,** because no keys were set.
  - ID reading and FAQ answers are covered by tests with a fake client.
  - Media download is covered by tests with a fake `fetch`, including the host allowlist and the size cap.
  - The webhook, the step machine, KYC checks, shift booking, escalation and the console were tested end to end.
- **Aadhaar is checked for format, not verified with UIDAI.** The Verhoeff digit catches typos, not a borrowed card. Real verification needs DigiLocker or an AUA/KUA partner, and the Aadhaar Act limits who may store Aadhaar data at all. That is why only the last four digits are kept, and an Aadhaar-only flow would need Offline e-KYC instead of photos.
- **Hindi and English only.** The checklist asked for regional languages. The message texts are in one place (`domain.ts`) and Claude answers in the worker's language, so adding Marathi, Tamil or Bengali means adding their texts and a language option. Voice notes, common with these workers, are not transcribed. They get the step's question again.
- **Bank details are format-checked, not verified.** A penny-drop check (₹1 to the account, matching the name) needs a payments partner such as Razorpay or Cashfree.
- **Documents live in Postgres without encryption at rest beyond the disk's.** That is fine for a 50-worker pilot. At scale they belong in object storage with a short-lived signed URL and a retention policy.
- **Free-form replies only.** WhatsApp lets a business send free-form text only within 24 hours of the person's last message. Every agent reply is inside that window, but a recruiter's reply or an approval sent a day later is not. Production needs approved utility templates for those.
- **A send can repeat after a crash.** If the worker dies after Meta accepts a message but before it records the send, the lease expires and the message goes again. WhatsApp has no idempotency key for sends.
- **Postgres queue instead of Redis/BullMQ,** from the checklist. Per-worker leases in Postgres keep each person's messages in order, retry with backoff and survive crashes without another service, and replies commit with the change they report.
- **No pgvector.** The FAQ is a short list, so Claude reads all of it and keywords cover the fallback. Embeddings would come with hundreds of answers.
- **No HR/ATS sync.** Approved workers stay here. Pushing them to the agency's ATS or payroll is the obvious next integration.
- **One agency per web deployment.** The web app uses one API key and has no login, so it belongs behind SSO.
- **In-memory rate limits** apply per instance.
