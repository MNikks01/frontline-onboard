import Link from "next/link";
import type { WorkerSummary } from "@/lib/api";
import { label, phone, shiftLabel, when } from "@/lib/format";
import { Badge, Empty, statusTone, Table, Td } from "./ui";

/** The worker table used on the dashboard and the worker list. */
export function WorkerTable({ workers, empty }: { workers: WorkerSummary[]; empty: string }) {
  return (
    <Table
      head={["Worker", "WhatsApp", "Step", "Status", "Shift", "Last update"]}
      empty={workers.length ? undefined : <Empty cols={6}>{empty}</Empty>}
    >
      {workers.map((w) => (
        <tr key={w.id}>
          <Td>
            <Link href={`/workers/${w.id}`} className="font-medium underline-offset-2 hover:underline">
              {w.name ?? `Worker #${w.id}`}
            </Link>
            {w.escalation ? <p className="text-xs text-red-700">{w.escalation}</p> : null}
          </Td>
          <Td className="whitespace-nowrap">{phone(w.phone)}</Td>
          <Td className="capitalize">{label(w.step)}</Td>
          <Td>
            <Badge tone={statusTone(w.status)}>{label(w.status)}</Badge>
          </Td>
          <Td>{w.shift ? shiftLabel(w.shift) : "—"}</Td>
          <Td className="whitespace-nowrap">{when(w.updatedAt)}</Td>
        </tr>
      ))}
    </Table>
  );
}

export const Stat = ({ title, value, tone = "" }: { title: string; value: string | number; tone?: string }) => (
  <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
    <p className="text-sm text-zinc-500">{title}</p>
    <p className={`text-2xl font-semibold ${tone}`}>{value}</p>
  </div>
);
