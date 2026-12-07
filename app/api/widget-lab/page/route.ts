import { gunzipSync } from "node:zlib";
import { readLink } from "@/lib/shortlink-server";

export const runtime = "nodejs";

/** The shared copy of an uploaded product page (lib/help/pageshare.ts): reads `links`
 *  {pg}00..{pg}{pn-1}, joins and unzips them, returns { ok, h, b, p, c } for pdp.js. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const pg = q.get("pg") || "", pn = Number(q.get("pn"));
  const fail = (error: string, status = 404) => Response.json({ ok: false, error }, { status });
  if (!/^[A-Za-z0-9]{6}$/.test(pg) || !Number.isInteger(pn) || pn < 1 || pn > 99) return fail("This preview link is damaged.", 400);
  const parts = await Promise.all(Array.from({ length: pn }, (_, i) => readLink(pg + String(i).padStart(2, "0"))));
  if (parts.some((l) => !l || l.k !== "w" || l.p !== "upload")) return fail("This shared page has expired or was never saved.");
  try {
    const b64 = parts.map((l) => l!.c).join("").replace(/-/g, "+").replace(/_/g, "/");
    const page = JSON.parse(gunzipSync(Buffer.from(b64, "base64")).toString("utf8"));
    if (typeof page?.h !== "string") throw new Error("shape");
    return Response.json({ ok: true, ...page }, { headers: { "cache-control": "public, max-age=3600, s-maxage=86400" } });
  } catch {
    return fail("This shared page is damaged.", 422);
  }
}
