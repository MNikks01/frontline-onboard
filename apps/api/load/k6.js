// k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=fob_... -e SECRET=<WHATSAPP_APP_SECRET> apps/api/load/k6.js
// Workers onboarding on WhatsApp (signed webhooks, some redelivered, some asking FAQ questions) while agency staff
// watch the dashboard and the worker list.
import http from "k6/http";
import crypto from "k6/crypto";
import { check, sleep } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const SECRET = __ENV.SECRET;
const AUTH = { headers: { authorization: `Bearer ${__ENV.API_KEY}`, "content-type": "application/json" } };
const NUMBER = "5550001";
// One worker's whole conversation: language, name, Aadhaar, a question, bank details, shift.
const SCRIPT = ["namaste", "2", "Ramesh Kumar", "2341 2341 2346", "salary kab milega?", "123456789012 SBIN0001234", "1"];

export const options = {
  scenarios: {
    workers: { executor: "constant-arrival-rate", exec: "onboard", rate: 8, timeUnit: "1s", duration: "40s", preAllocatedVUs: 40 },
    staff: {
      executor: "ramping-vus",
      exec: "staff",
      stages: [
        { duration: "10s", target: 40 },
        { duration: "30s", target: 40 },
        { duration: "5s", target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{scenario:workers}": ["p(95)<300"],
    "http_req_duration{scenario:staff}": ["p(95)<300"],
  },
};

export function setup() {
  http.put(`${BASE}/v1/agency`, JSON.stringify({ name: "Load Test Staffing", waPhoneNumberId: NUMBER }), AUTH);
  http.post(
    `${BASE}/v1/faqs`,
    JSON.stringify({ question: "When is salary paid?", answerEn: "On the 7th.", answerHi: "7 तारीख को।", keywords: ["salary"] }),
    AUTH,
  );
  const start = new Date(Date.now() + 2 * 86_400_000);
  http.post(
    `${BASE}/v1/shifts`,
    JSON.stringify({
      site: "Load Warehouse",
      startsAt: start.toISOString(),
      endsAt: new Date(+start + 8 * 3_600_000).toISOString(),
      slots: 10_000,
    }),
    AUTH,
  );
}

function webhook(id, from, text) {
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      { changes: [{ value: { metadata: { phone_number_id: NUMBER }, messages: [{ id, from, type: "text", text: { body: text } }] } }] },
    ],
  });
  const sig = crypto.hmac("sha256", SECRET, body, "hex");
  return http.post(`${BASE}/webhooks/whatsapp`, body, {
    headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` },
  });
}

export function onboard() {
  const from = `9198${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
  SCRIPT.forEach((text, i) => {
    const id = `wamid.k6.${from}.${i}`;
    check(webhook(id, from, text), { "webhook 200": (r) => r.status === 200 });
    if (i === 0 && __ITER % 10 === 0) webhook(id, from, text); // Meta redelivers some messages
    sleep(0.2);
  });
}

export function staff() {
  const res = http.batch([
    ["GET", `${BASE}/v1/dashboard`, null, AUTH],
    ["GET", `${BASE}/v1/candidates?limit=50`, null, AUTH],
    ["GET", `${BASE}/v1/candidates?status=needs_human&limit=50`, null, AUTH],
  ]);
  check(res[0], { "dashboard 200": (r) => r.status === 200 });
  check(res[1], { "workers 200": (r) => r.status === 200 });
  sleep(0.5);
}
