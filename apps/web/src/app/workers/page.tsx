import Link from "next/link";
import { apiGet, configured, Status, WorkerListSchema } from "@/lib/api";
import { label } from "@/lib/format";
import { WorkerTable } from "../components";
import { NeedsKey } from "../ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Workers" };

const TABS = ["all", ...Status.options] as const;

export default async function WorkersPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const parsed = Status.safeParse((await searchParams).status);
  const status = parsed.success ? parsed.data : undefined;
  const list = await apiGet(`/v1/candidates?limit=100${status ? `&status=${status}` : ""}`, WorkerListSchema);
  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-semibold tracking-tight">Workers</h1>
      <nav className="flex flex-wrap gap-2 text-sm">
        {TABS.map((t) => {
          const active = (t === "all" && !status) || t === status;
          return (
            <Link
              key={t}
              href={t === "all" ? "/workers" : `/workers?status=${t}`}
              className={`rounded-full px-3 py-1 capitalize ${active ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "bg-zinc-100 dark:bg-zinc-800"}`}
            >
              {label(t)}
            </Link>
          );
        })}
      </nav>
      <WorkerTable workers={list?.candidates ?? []} empty="No workers here yet. They appear when they message your WhatsApp number." />
    </div>
  );
}
