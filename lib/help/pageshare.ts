import { randomId, saveLink } from "@/lib/shortlink";

/** Shares an uploaded product page so its preview link opens in any browser.
 *
 *  The preview frame hands over only what it renders (styles + product section, as JSON). That
 *  is gzipped, base64url-encoded and split into `links` records with page "upload", ids
 *  `{prefix}{00..98}`, so the share settings carry only `src.pg` (prefix) and `src.pn` (count).
 *  /api/widget-lab/page joins them back. Chunks are as large as the published Firestore rule
 *  allows: 400,000 characters (firebase/firestore.rules), else the older 8,000 cap. */

const SIZES = [400000, 7900];
export const MAX_CHUNKS = 99;

async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type Shared = { pg: string; pn: number } | { error: string };

export async function sharePage(slim: string): Promise<Shared> {
  const code = b64url(await gzip(slim));
  for (const size of SIZES) {
    const pn = Math.ceil(code.length / size);
    if (pn > MAX_CHUNKS) break;
    const pg = randomId(6);
    const part = (i: number) => saveLink("w", "upload", code.slice(i * size, (i + 1) * size), pg + String(i).padStart(2, "0"));
    /* The first chunk tells whether the rule takes this size; only then write the rest. */
    if (!(await part(0))) continue;
    const rest = await Promise.all(Array.from({ length: pn - 1 }, (_, i) => part(i + 1)));
    if (rest.some((id) => !id)) return { error: "The page could not be saved for sharing. Try again." };
    return { pg, pn };
  }
  return { error: "This saved page is too large to share. Load the product link instead." };
}
