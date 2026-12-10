import { apiGet, configured, DashboardSchema } from "@/lib/api";
import { label, minutes, when } from "@/lib/format";
import { Stat, WorkerTable } from "./components";
import { AutoRefresh } from "./forms";
import { Empty, NeedsKey, Table, Td } from "./ui";

export const dynamic = "force-dynamic";

const STEPS = ["language", "name", "aadhaar", "bank", "shift"] as const;

export default async function DashboardPage() {
  if (!configured()) return <NeedsKey />;
  const d = await apiGet("/v1/dashboard", DashboardSchema);
  if (!d) return null;
  const s = (k: string) => d.statuses[k as keyof typeof d.statuses] ?? 0;
  const widest = Math.max(1, ...STEPS.map((k) => d.steps[k] ?? 0));
  return (
    <div className="space-y-8">
      <AutoRefresh seconds={30} />
      <section className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Onboarding status</h1>
        <p className="max-w-2xl text-zinc-600 dark:text-zinc-400">
          Workers message the agency on WhatsApp in English or Hindi. The agent collects their name, Aadhaar, bank details and first shift,
          answers questions from your FAQ, and hands the conversation to a person when it cannot help.
        </p>
      </section>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat title="Onboarding" value={s("onboarding")} />
        <Stat title="Waiting for a person" value={s("needs_human")} tone={s("needs_human") ? "text-red-700" : ""} />
        <Stat title="To review" value={s("review")} tone={s("review") ? "text-amber-700" : ""} />
        <Stat title="Approved" value={s("approved")} />
        <Stat title="Median time to finish" value={`${minutes(d.medianMinutesToFinish)} (${d.finished})`} />
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Waiting for a person</h2>
        <p className="text-sm text-zinc-500">The agent has stopped replying to these workers until someone hands the conversation back.</p>
        <WorkerTable workers={d.escalations} empty="No one is waiting." />
      </section>

      <div className="grid gap-8 md:grid-cols-2">
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Where workers are</h2>
          <ul className="space-y-2 text-sm">
            {STEPS.map((k) => (
              <li key={k} className="grid grid-cols-[6rem_1fr_2rem] items-center gap-3">
                <span className="capitalize">{label(k)}</span>
                <span className="h-3 rounded bg-zinc-100 dark:bg-zinc-800">
                  <span
                    className="block h-3 rounded bg-zinc-700 dark:bg-zinc-300"
                    style={{ width: `${((d.steps[k] ?? 0) / widest) * 100}%` }}
                  />
                </span>
                <span className="text-right tabular-nums">{d.steps[k] ?? 0}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Shifts</h2>
          <Table head={["Site", "Starts", "Filled"]} empty={d.shifts.length ? undefined : <Empty cols={3}>No upcoming shifts.</Empty>}>
            {d.shifts.map((sh) => (
              <tr key={sh.id}>
                <Td>{sh.site}</Td>
                <Td className="whitespace-nowrap">{when(sh.startsAt)}</Td>
                <Td className={sh.booked >= sh.slots ? "font-medium text-emerald-700" : ""}>
                  {sh.booked} / {sh.slots}
                </Td>
              </tr>
            ))}
          </Table>
        </section>
      </div>
    </div>
  );
}
