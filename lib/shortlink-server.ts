/** Server side of the short preview links (see lib/shortlink.ts). */

const ID = /^[A-Za-z0-9]{8}$/;
const CODE = /^[A-Za-z0-9_-]{1,400000}$/;
const PAGE = /^[a-z0-9-]{1,40}$/;

export type Link = { c: string; k: string; p: string };

/** Reads links/{id} through the Firestore REST API; the collection is public-read by rule. */
export async function readLink(id: string): Promise<Link | null> {
  if (!ID.test(id)) return null;
  const pid = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, key = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
  if (!pid) return null;
  const url = `https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents/links/${id}` + (key ? `?key=${key}` : "");
  try {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) return null;
    const j = await r.json();
    const f = j.fields || {};
    const link = { c: f.c?.stringValue || "", k: f.k?.stringValue || "", p: f.p?.stringValue || "" };
    return CODE.test(link.c) && PAGE.test(link.p) ? link : null;
  } catch {
    return null;
  }
}

/** Serves a lab preview page with its settings injected, so the page needs no #c= hash. */
export async function servePreview(req: Request, path: string, code: string): Promise<Response> {
  if (!CODE.test(code)) return notFound();
  const r = await fetch(new URL(path, req.url), { cache: "no-store" });
  if (!r.ok) return notFound();
  const dir = path.slice(0, path.lastIndexOf("/") + 1);
  const inject = `<base href="${dir}"><script>window.__SB_C=${JSON.stringify(code)};</script>`;
  const html = (await r.text()).replace(/<head([^>]*)>/i, (h) => h + inject);
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });
}

export function notFound(): Response {
  return new Response("<!doctype html><meta charset=utf-8><title>Preview not found</title><p style=\"font:15px system-ui;padding:40px\">This preview link has expired or was never created.</p>",
    { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
}

/** Local testing only: /w/anything?c=<code> serves without Firestore. */
export function devCode(req: Request): string | null {
  if (process.env.NODE_ENV === "production") return null;
  return new URL(req.url).searchParams.get("c");
}
