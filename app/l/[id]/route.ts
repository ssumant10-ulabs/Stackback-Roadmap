import { devCode, notFound, readLink, servePreview } from "@/lib/shortlink-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PAGES = new Set(["subscription", "bundles"]);

/** Short Landing Page Lab preview link: /l/{id}. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const dev = devCode(req);
  const link = dev ? { c: dev, k: "l", p: new URL(req.url).searchParams.get("p") || "subscription" } : await readLink(id);
  if (!link || link.k !== "l" || !PAGES.has(link.p)) return notFound();
  return servePreview(req, `/lp-design/${link.p}.html`, link.c);
}
