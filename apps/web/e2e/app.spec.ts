import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";

// Must be the web app's own key (WEB_API_KEY): the console shows only that key's data.
const API = process.env.API_URL ?? "http://localhost:3000";
const KEY = process.env.E2E_API_KEY;
const SECRET = process.env.E2E_WA_SECRET;
const stamp = Date.now();
const number = `880${stamp % 1_000_000_000}`;
const worker = `9196${String(stamp % 100_000_000).padStart(8, "0")}`;
const site = `E2E Warehouse ${stamp}`;
// Names are letters only, so each run's worker gets its own: 1796... becomes "Sunita Bhjg...".
const name = `Sunita ${[...String(stamp).slice(-6)]
  .map((d) => "abcdefghij"[Number(d)])
  .join("")
  .replace(/^./, (c) => c.toUpperCase())}`;
let seq = 0;

/** A worker's WhatsApp message, signed the way Meta signs it. */
async function say(request: APIRequestContext, text: string) {
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: number },
              messages: [{ id: `wamid.e2e.${stamp}.${++seq}`, from: worker, type: "text", text: { body: text } }],
            },
          },
        ],
      },
    ],
  });
  const sig = createHmac("sha256", SECRET!).update(body).digest("hex");
  const res = await request.post(`${API}/webhooks/whatsapp`, {
    headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` },
    data: body,
  });
  expect(res.status()).toBe(200);
}

test.beforeAll(() => {
  test.skip(!KEY || !SECRET, "E2E_API_KEY and E2E_WA_SECRET not set");
});

test("an agency sets up, a worker onboards on WhatsApp, a person answers their question, and the worker is approved", async ({
  page,
  request,
}) => {
  // Setup: the agency's number, an FAQ answer and a shift.
  await page.goto("/setup");
  await page.getByLabel("Name", { exact: true }).fill(`E2E Staffing ${stamp}`);
  await page.getByLabel("WhatsApp phone number ID (from Meta)").fill(number);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved")).toBeVisible();

  await page.getByLabel("Question").fill("When is salary paid?");
  await page.getByLabel("Answer in English").fill("Salary is paid on the 7th of every month.");
  await page.getByLabel("Answer in Hindi").fill("सैलरी हर महीने 7 तारीख को आती है।");
  await page.getByLabel(/Keywords/).fill("salary, सैलरी");
  await page.getByRole("button", { name: "Add question" }).click();
  await expect(page.getByRole("cell", { name: "Salary is paid on the 7th of every month." }).first()).toBeVisible();

  // Two hours from now, so this run's shift is among the five soonest the agent offers. The form takes IST wall-clock time.
  const ist = (ms: number) => new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 16);
  const start = Date.now() + 2 * 3_600_000;
  await page.getByLabel("Site").fill(site);
  await page.getByLabel("Starts (IST)").fill(ist(start));
  await page.getByLabel("Ends (IST)").fill(ist(start + 8 * 3_600_000));
  await page.getByLabel("Workers needed").fill("3");
  await page.getByRole("button", { name: "Add shift" }).click();
  await expect(page.getByRole("cell", { name: site })).toBeVisible();

  // The worker starts in English and asks something the FAQ does not cover: it goes to a person.
  for (const m of ["hello", "1", name, "Can I bring my sister to work?"]) await say(request, m);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Onboarding status" })).toBeVisible();
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("link", { name })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole("link", { name }).click();
  await page.waitForURL(/\/workers\/\d+$/);
  await expect(page.getByRole("heading", { name: "Waiting for a person" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Question the agent could not answer: Can I bring my sister to work?" })).toBeVisible();

  await page.getByLabel("Message on WhatsApp").fill("Yes, she can apply too. Ask her to message this number.");
  await page.locator("form").filter({ hasText: "Message on WhatsApp" }).getByLabel("Your name").fill("E2E Recruiter");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("cell", { name: "Replied on WhatsApp" })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Yes, she can apply too." })).toBeVisible();
  await page.locator("form").filter({ hasText: "Hand back" }).getByLabel("Your name").fill("E2E Recruiter");
  await page.getByRole("button", { name: "Hand back to the agent" }).click();
  await expect(page.getByRole("cell", { name: "Handed back to the agent" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Waiting for a person" })).toHaveCount(0);

  // The agent picks up again; the FAQ answers the salary question without a person.
  for (const m of ["2341 2341 2346", "when is salary paid?", "123456789012 SBIN0001234"]) await say(request, m);
  // Earlier runs' shifts may be listed too: reply with the number the agent gave this run's shift.
  const id = /\/workers\/(\d+)$/.exec(page.url())![1];
  let choice = "";
  await expect(async () => {
    const w = (await (await request.get(`${API}/v1/candidates/${id}`, { headers: { authorization: `Bearer ${KEY}` } })).json()) as {
      conversation: { text: string }[];
    };
    const list = w.conversation.at(-1)?.text ?? "";
    choice = new RegExp(`(\\d+)\\. ${site}`).exec(list)?.[1] ?? "";
    expect(choice).not.toBe("");
  }).toPass({ timeout: 30_000 });
  await say(request, choice);
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByText("Salary is paid on the 7th of every month.")).toBeVisible();
  await expect(page.getByText("XXXX XXXX 2346")).toBeVisible();
  await expect(page.getByText("XXXX9012", { exact: true })).toBeVisible();
  await expect(page.getByText(new RegExp(`^${site}`))).toBeVisible();

  const review = page.locator("form").filter({ hasText: "Approve" });
  await review.getByLabel("Your name").fill("E2E Recruiter");
  await review.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("heading").getByText("approved")).toBeVisible();
  await expect(page.getByText("Congratulations! Your onboarding is complete.")).toBeVisible();

  await page.goto("/");
  await expect(page.getByRole("row", { name: new RegExp(site) })).toContainText("1 / 3");
});
