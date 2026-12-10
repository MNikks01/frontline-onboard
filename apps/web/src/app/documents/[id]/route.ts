import { apiRaw, configured, Id } from "@/lib/api";

const VIEWABLE = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

/** Streams a worker's document from the API, so the browser never holds the API key. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Id.safeParse((await params).id);
  if (!configured() || !id.success) return new Response("Not found", { status: 404 });
  const res = await apiRaw(`/v1/documents/${id.data}`);
  if (!res.ok) return new Response("Not found", { status: res.status === 404 ? 404 : 502 });
  const type = res.headers.get("content-type") ?? "";
  return new Response(res.body, {
    headers: {
      "content-type": VIEWABLE.has(type) ? type : "application/octet-stream",
      "content-disposition": VIEWABLE.has(type) ? "inline" : "attachment",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
