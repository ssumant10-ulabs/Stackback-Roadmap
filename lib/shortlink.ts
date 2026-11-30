import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { fbDb } from "@/lib/firebase";

/** Short, clean share links for the Widget lab and Landing Page Lab.
 *
 *  The lab settings (the base64url `c` code) are saved once in Firestore `links/{id}` and the
 *  link becomes `{SHORT_ORIGIN}/w/{id}` (widget) or `/l/{id}` (landing page). The route at that
 *  path looks the code up and serves the preview page with it, so the address stays clean.
 *  With no Firebase, or if the write fails, the long `#c=` link is returned unchanged. */

const ALPH = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const SHORT_ORIGIN = process.env.NEXT_PUBLIC_SHORT_ORIGIN || "";

export async function shortLink(kind: "w" | "l", page: string, code: string, longUrl: string): Promise<string> {
  const db = fbDb();
  if (!db || !code) return longUrl;
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => ALPH[b % ALPH.length]).join("");
  try {
    await setDoc(doc(db, "links", id), { c: code, k: kind, p: page, at: serverTimestamp() });
  } catch {
    return longUrl;
  }
  return `${SHORT_ORIGIN || window.location.origin}/${kind}/${id}`;
}
