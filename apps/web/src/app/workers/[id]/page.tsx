import { notFound } from "next/navigation";
import { apiGet, configured, Id, WorkerSchema } from "@/lib/api";
import { label, phone, shiftLabel, when } from "@/lib/format";
import { decide, resolveEscalation } from "../../actions";
import { button, input, ReplyForm } from "../../forms";
import { Badge, Empty, ErrorNote, NeedsKey, statusTone, Table, Td } from "../../ui";

export const dynamic = "force-dynamic";

const Row = ({ k, children }: { k: string; children: React.ReactNode }) => (
  <div className="grid grid-cols-[9rem_1fr] gap-3 py-1 text-sm">
    <dt className="text-zinc-500">{k}</dt>
    <dd>{children}</dd>
  </div>
);

export default async function WorkerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  if (!configured()) return <NeedsKey />;
  const id = Id.safeParse((await params).id);
  if (!id.success) notFound();
  const w = await apiGet(`/v1/candidates/${id.data}`, WorkerSchema);
  if (!w) notFound();
  return (
    <div className="space-y-8">
      <section className="space-y-2">
        <h1 className="flex flex-wrap items-center gap-3 text-3xl font-semibold tracking-tight">
          {w.name ?? `Worker #${w.id}`} <Badge tone={statusTone(w.status)}>{label(w.status)}</Badge>
        </h1>
        <p className="text-zinc-600 dark:text-zinc-400">
          {phone(w.phone)} · {w.language === "hi" ? "Hindi" : w.language === "en" ? "English" : "Language not chosen"} · step:{" "}
          <span className="capitalize">{label(w.step)}</span>
        </p>
        <ErrorNote error={(await searchParams).error} />
      </section>

      {w.status === "needs_human" ? (
        <section className="space-y-3 rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950">
          <h2 className="text-lg font-semibold">Waiting for a person</h2>
          <p className="text-sm">{w.escalation}</p>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            The agent is quiet until you hand back. Reply below, then hand back and it asks the worker for the {label(w.step)} step again.
          </p>
          <form action={resolveEscalation} className="flex items-end gap-3">
            <input type="hidden" name="id" value={w.id} />
            <label className="flex flex-col gap-1 text-sm">
              Your name
              <input name="by" required maxLength={100} className={`${input} w-48`} />
            </label>
            <button className={button}>Hand back to the agent</button>
          </form>
        </section>
      ) : null}

      {w.status === "review" ? (
        <section className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950">
          <h2 className="text-lg font-semibold">Review</h2>
          {w.reviewNote ? <p className="text-sm font-medium text-amber-900 dark:text-amber-300">{w.reviewNote}</p> : null}
          <form action={decide} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="id" value={w.id} />
            <label className="flex flex-col gap-1 text-sm">
              Your name
              <input name="by" required maxLength={100} className={`${input} w-48`} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Note to the worker (needed to reject)
              <input name="note" maxLength={500} className={`${input} w-72`} />
            </label>
            <button name="approve" value="true" className={button}>
              Approve
            </button>
            <button name="approve" value="false" className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-700">
              Reject
            </button>
          </form>
        </section>
      ) : null}

      <div className="grid gap-8 md:grid-cols-2">
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Details</h2>
          <dl>
            <Row k="Aadhaar">
              {w.aadhaar ?? "—"}
              {w.aadhaarSource ? (
                <span className="text-zinc-500"> ({w.aadhaarSource === "document" ? "read from photo" : "typed"})</span>
              ) : null}
            </Row>
            <Row k="Name on document">{w.documentName ?? "—"}</Row>
            <Row k="Bank account">{w.bankAccount ?? "—"}</Row>
            <Row k="IFSC">{w.ifsc ?? "—"}</Row>
            <Row k="First shift">{w.shift ? shiftLabel(w.shift) : "—"}</Row>
            <Row k="Started">{when(w.createdAt)}</Row>
          </dl>
          {w.documents.map((d) => (
            <figure key={d.id} className="space-y-1">
              {d.mediaType.startsWith("image/") ? (
                // A worker's ID photo, served by this console's own route with the key kept server-side.
                <img
                  src={`/documents/${d.id}`}
                  alt={`Document ${d.id}`}
                  className="max-h-64 rounded border border-zinc-200 dark:border-zinc-800"
                />
              ) : (
                <a href={`/documents/${d.id}`} className="text-sm underline">
                  Document {d.id} ({d.mediaType})
                </a>
              )}
              <figcaption className="text-xs text-zinc-500">
                {d.extracted
                  ? `Read as ${d.extracted.docType}: ${d.extracted.name ?? "no name"}, ${d.extracted.idNumber ?? "no number"}`
                  : "Not read"}{" "}
                · {when(d.createdAt)}
              </figcaption>
            </figure>
          ))}
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Conversation</h2>
          <ol className="max-h-[28rem] space-y-2 overflow-y-auto rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            {w.conversation.map((m, i) => (
              <li key={i} className={`flex ${m.direction === "out" ? "justify-end" : ""}`}>
                <p
                  className={`max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${m.direction === "out" ? "bg-emerald-50 dark:bg-emerald-950" : "bg-zinc-100 dark:bg-zinc-800"}`}
                  title={`${when(m.at)}${m.status ? ` · ${m.status}` : ""}`}
                >
                  {m.text}
                </p>
              </li>
            ))}
          </ol>
          <ReplyForm id={w.id} />
        </section>
      </div>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">History</h2>
        <Table head={["When", "What", "By"]} empty={w.events.length ? undefined : <Empty cols={3}>Nothing yet.</Empty>}>
          {w.events.map((e, i) => (
            <tr key={i}>
              <Td className="whitespace-nowrap">{when(e.at)}</Td>
              <Td>{e.detail}</Td>
              <Td>{e.actor}</Td>
            </tr>
          ))}
        </Table>
      </section>
    </div>
  );
}
