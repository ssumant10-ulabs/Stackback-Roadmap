import { devCode, notFound, readLink, servePreview } from "@/lib/shortlink-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Short Widget lab preview link: /w/{id}. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const dev = devCode(req);
  const link = dev ? { c: dev, k: "w", p: "pdp" } : await readLink(id);
  /* Page chunks of a shared upload ("upload") are data for /api/widget-lab/page, not links. */
  if (!link || link.k !== "w" || link.p !== "pdp") return notFound();
  return servePreview(req, "/widget-lab/pdp.html", link.c);
}
