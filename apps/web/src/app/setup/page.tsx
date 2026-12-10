import { AgencySchema, apiGet, configured, FaqListSchema, ShiftListSchema } from "@/lib/api";
import { when } from "@/lib/format";
import { deleteFaq } from "../actions";
import { AgencyForm, FaqForm, ShiftForm } from "../forms";
import { Empty, ErrorNote, NeedsKey, Table, Td } from "../ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "FAQ, shifts and number" };

export default async function SetupPage({ searchParams }: { searchParams: Promise<{ error?: string | string[] }> }) {
  if (!configured()) return <NeedsKey />;
  const [agency, faqs, shifts] = await Promise.all([
    apiGet("/v1/agency", AgencySchema),
    apiGet("/v1/faqs", FaqListSchema),
    apiGet("/v1/shifts?limit=100", ShiftListSchema),
  ]);
  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-semibold tracking-tight">FAQ, shifts and number</h1>
      <ErrorNote error={(await searchParams).error} />
      <AgencyForm name={agency?.name ?? null} waPhoneNumberId={agency?.waPhoneNumberId ?? null} />

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Upcoming shifts</h2>
        <p className="text-sm text-zinc-500">The agent offers the five soonest shifts with open places.</p>
        <Table
          head={["Site", "Starts", "Ends", "Filled"]}
          empty={shifts?.shifts.length ? undefined : <Empty cols={4}>No shifts yet.</Empty>}
        >
          {(shifts?.shifts ?? []).map((s) => (
            <tr key={s.id}>
              <Td>{s.site}</Td>
              <Td className="whitespace-nowrap">{when(s.startsAt)}</Td>
              <Td className="whitespace-nowrap">{when(s.endsAt)}</Td>
              <Td>
                {s.booked} / {s.slots}
              </Td>
            </tr>
          ))}
        </Table>
        <ShiftForm />
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Questions the agent answers</h2>
        <p className="text-sm text-zinc-500">It answers only from these. Anything else goes to a person.</p>
        <Table
          head={["Question", "English", "Hindi", ""]}
          empty={faqs?.faqs.length ? undefined : <Empty cols={4}>No questions yet.</Empty>}
        >
          {(faqs?.faqs ?? []).map((f) => (
            <tr key={f.id}>
              <Td className="font-medium">{f.question}</Td>
              <Td>{f.answerEn}</Td>
              <Td>{f.answerHi}</Td>
              <Td>
                <form action={deleteFaq}>
                  <input type="hidden" name="id" value={f.id} />
                  <button className="text-sm text-red-700 underline">Remove</button>
                </form>
              </Td>
            </tr>
          ))}
        </Table>
        <FaqForm />
      </section>
    </div>
  );
}
