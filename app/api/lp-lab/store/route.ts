import { NextResponse } from "next/server";
import { getText, safeUrl } from "@/lib/net/storefront";

/** A store's name, logo and banner, for the Landing Page Lab's header and top banner.
 *
 *  GET /api/lp-lab/store?url=https://store.com&handle=<collection handle>
 *
 *  Reads the store's home page (and the collection's page when a handle is given) through the
 *  same guarded fetch as the other lab routes, and returns only strings: the logo URL (the
 *  header logo image, else the JSON-LD Organization logo), the store name (og:site_name, else
 *  the page title) and the banner (the collection page's hero image, else the collection's
 *  own image, else the home page's first slideshow or banner image). Never the page. */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });

function absolute(src: string, origin: string): string | null {
  const s = src.replace(/&amp;/g, "&").replace(/\\\//g, "/").trim();
  try {
    const u = new URL(s.startsWith("//") ? "https:" + s : s, origin);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch { return null; }
}

/* The largest candidate of an <img>: srcset's last entry, else src, else data-src. Shopify CDN
   images are asked for at 1600 wide, enough for a full-width banner. */
function imgUrl(tag: string, origin: string): string | null {
  const set = /\b(?:data-)?srcset="([^"]+)"/i.exec(tag)?.[1];
  const last = set ? set.split(",").map((x) => x.trim().split(/\s+/)[0]).filter(Boolean).pop() : undefined;
  const raw = last || /\bsrc="([^"]+)"/i.exec(tag)?.[1] || /\bdata-src="([^"]+)"/i.exec(tag)?.[1];
  if (!raw || /^data:/.test(raw)) return null;
  const abs = absolute(raw.replace(/\{width\}/g, "1600"), origin);
  if (!abs) return null;
  try {
    const u = new URL(abs);
    if (/\/cdn\/shop\/|cdn\.shopify\.com/.test(abs)) { u.searchParams.set("width", "1600"); u.searchParams.delete("height"); u.searchParams.delete("crop"); }
    return u.toString();
  } catch { return abs; }
}

/* The first image inside a banner-like block: Dawn's banner__media, slideshow and
   collection-hero, and the class names most other themes use for the same thing. */
const BANNER_MARK = /class="[^"]*\b(?:collection-hero__image|collection-hero|banner__media|slideshow|slider-banner|hero-banner|hero__image|hero|image-banner|main-banner|banner-image|banner)\b[^"]*"/gi;
function bannerIn(html: string, origin: string): string | null {
  BANNER_MARK.lastIndex = 0;
  for (let m = BANNER_MARK.exec(html); m; m = BANNER_MARK.exec(html)) {
    const tail = html.slice(m.index, m.index + 4000);
    const tags = tail.match(/<img\b[^>]*>/gi) || [];
    for (const t of tags.slice(0, 3)) {
      if (/logo|icon|badge|payment/i.test(t)) continue;
      const u = imgUrl(t, origin);
      if (u) return u;
    }
    /* a CSS background on the banner block itself */
    const bg = /background(?:-image)?\s*:\s*url\(\s*['"]?([^'")]+)/i.exec(tail.slice(0, 1200))?.[1];
    if (bg) { const u = absolute(bg, origin); if (u) return u; }
  }
  return null;
}

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const u = safeUrl(q.get("url") || "");
  if (!u) return fail("Paste the store link, for example yourstore.com", 400);
  const handle = (q.get("handle") || "").replace(/[^a-z0-9_-]/gi, "").slice(0, 120);
  const coll = handle && handle !== "all";

  const [homeR, collR, jsonR] = await Promise.allSettled([
    getText(u.origin + "/", 1_500_000, 10_000),
    coll ? getText(`${u.origin}/collections/${handle}`, 1_500_000, 10_000) : Promise.resolve(""),
    coll ? getText(`${u.origin}/collections/${handle}.json`, 200_000, 8_000) : Promise.resolve(""),
  ]);
  const html = homeR.status === "fulfilled" ? homeR.value : "";
  if (!html) return fail("We could not open that store's home page.", 502);
  const collHtml = collR.status === "fulfilled" ? collR.value : "";
  let collImage: string | null = null;
  try {
    const src = jsonR.status === "fulfilled" && jsonR.value ? JSON.parse(jsonR.value)?.collection?.image?.src : null;
    collImage = src ? imgUrl(`<img src="${src}">`, u.origin) : null;
  } catch { collImage = null; }

  const ldLogo = /"@type"\s*:\s*"Organization"[\s\S]{0,600}?"logo"\s*:\s*(?:\{[^}]*?"url"\s*:\s*)?"([^"]+)"/.exec(html)?.[1];
  const imgTags = html.match(/<img\b[^>]*>/gi) || [];
  const headerImg = imgTags.find((t) => /class="[^"]*logo[^"]*"/i.test(t)) || imgTags.find((t) => /alt="[^"]*logo[^"]*"/i.test(t));
  const headerSrc = headerImg ? (/\bsrc="([^"]+)"/i.exec(headerImg)?.[1] || /\bsrcset="([^"\s,]+)/i.exec(headerImg)?.[1]) : undefined;
  const logo = (headerSrc && absolute(headerSrc, u.origin)) || (ldLogo && absolute(ldLogo, u.origin)) || null;

  const site = /<meta[^>]+property="og:site_name"[^>]+content="([^"]+)"/i.exec(html)?.[1]
    || /<title>([^<|–-]+)/i.exec(html)?.[1];
  const name = site ? site.replace(/&amp;/g, "&").replace(/&#39;/g, "'").trim().slice(0, 60) : null;

  const banner = (collHtml && bannerIn(collHtml, u.origin)) || collImage || bannerIn(html, u.origin) || null;

  return NextResponse.json({ ok: true, name, logo, banner });
}
