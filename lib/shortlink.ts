import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { fbDb } from "@/lib/firebase";

/** Short, clean share links for the Widget lab and Landing Page Lab.
 *
 *  The lab settings (the base64url `c` code) are saved once in Firestore `links/{id}` and the
 *  link becomes `{SHORT_ORIGIN}/w/{id}` (widget) or `/l/{id}` (landing page). The route at that
 *  path looks the code up and serves the preview page with it, so the address stays clean.
 *  With no Firebase, or if the write fails, the long `#c=` link is returned unchanged. */

const ALPH = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** Production share links use the masked preview domain; local and preview builds keep their own. */
const PREVIEW_HOST = "https://stackback-widget-preview.vercel.app";
export const SHORT_ORIGIN = process.env.NEXT_PUBLIC_SHORT_ORIGIN || "";
const originFor = () => SHORT_ORIGIN || (window.location.hostname === "stackback-roadmap.vercel.app" ? PREVIEW_HOST : window.location.origin);

export const randomId = (n: number): string => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => ALPH[b % ALPH.length]).join("");

/** Writes one `links/{id}` record (create-only by rule) and returns its id, or null. */
export async function saveLink(kind: "w" | "l", page: string, code: string, id = randomId(8)): Promise<string | null> {
  const db = fbDb();
  if (!db) return null;
  try {
    await setDoc(doc(db, "links", id), { c: code, k: kind, p: page, at: serverTimestamp() });
    return id;
  } catch {
    return null;
  }
}

/* One short link per settings code per page load, so Copy and Open share it. */
const made = new Map<string, string>();

export async function shortLink(kind: "w" | "l", page: string, code: string, longUrl: string): Promise<string> {
  const key = kind + "|" + page + "|" + code;
  const hit = made.get(key);
  if (hit) return hit;
  const id = code ? await saveLink(kind, page, code) : null;
  if (!id) return longUrl;
  const url = `${originFor()}/${kind}/${id}`;
  made.set(key, url);
  return url;
}

/** Opens the preview in a new tab on its short link. The tab opens first (inside the click, so
 *  pop-up blockers allow it) and is pointed at the link once it exists. */
export async function openShort(kind: "w" | "l", page: string, code: string, longUrl: string): Promise<void> {
  const w = window.open("", "_blank");
  const url = await shortLink(kind, page, code, longUrl);
  if (w) { w.opener = null; w.location.href = url; } else window.open(url, "_blank", "noreferrer");
}
