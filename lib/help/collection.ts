/** Shopify's public product records (`/collections/<handle>/products.json`, `/products.json`)
 *  mapped to what the Landing Page Lab's picker shows. Shared by the browser read and the
 *  server fallback (app/api/lp-lab/collection), so both pick the same price and variants. */

export type LabProduct = {
  name: string; handle?: string; price: number; mrp?: number; image?: string; cat?: string;
  option?: string; variants?: string[]; available?: boolean;
};
type ShopifyVariant = {
  id?: number; title?: string; price?: string; compare_at_price?: string | null; available?: boolean;
  featured_image?: { src?: string } | null;
};
export type ShopifyProduct = {
  title?: string; handle?: string; product_type?: string; images?: { src?: string }[];
  options?: { name?: string }[]; variants?: ShopifyVariant[];
};

const abs = (s: unknown) => { const v = String(s || ""); return v.startsWith("//") ? "https:" + v : v; };

export function mapShopifyProducts(list: ShopifyProduct[]): LabProduct[] {
  return list.slice(0, 1000).map((p) => {
    const vs = p.variants || [];
    const prices = vs.map((v) => Number(v.price)).filter((n) => n > 0);
    const price = prices.length ? Math.min(...prices) : 0;
    const cheapest = vs.find((v) => Number(v.price) === price);
    const mrp = Number(cheapest?.compare_at_price) || 0;
    const names = vs.map((v) => String(v.title || "")).filter((t) => t && t !== "Default Title");
    return {
      name: String(p.title || ""), handle: String(p.handle || ""), price, mrp: mrp > price ? mrp : undefined,
      image: abs(p.images?.[0]?.src).replace(/\?v=\d+$/, "") || undefined, cat: String(p.product_type || "") || undefined,
      option: names.length > 1 ? String(p.options?.[0]?.name || "Option") : undefined,
      variants: names.length > 1 ? names.slice(0, 6) : undefined,
      available: vs.some((v) => v.available !== false),
    };
  }).filter((p) => p.name && p.price > 0);
}

/** Every variant with its own price, for the Widget Lab's add-on list (the live add-on widget
 *  shows a variant picker per product). */
export type AddonProduct = {
  title: string; handle: string; image?: string; option: string;
  variants: { id: number; title: string; price: number; compare?: number; available: boolean; image?: string }[];
};
export function mapAddonProducts(list: ShopifyProduct[]): AddonProduct[] {
  return list.slice(0, 1000).map((p, i) => ({
    title: String(p.title || ""), handle: String(p.handle || ""),
    image: abs(p.images?.[0]?.src) || undefined, option: String(p.options?.[0]?.name || "Title"),
    variants: (p.variants || []).map((v, j) => ({
      id: Number(v.id) || (i + 1) * 1000 + j, title: String(v.title || "Default Title"), price: Number(v.price) || 0,
      compare: Number(v.compare_at_price) > Number(v.price) ? Number(v.compare_at_price) : undefined,
      available: v.available !== false, image: abs(v.featured_image?.src) || undefined,
    })).filter((v) => v.price > 0),
  })).filter((p) => p.title && p.variants.length > 0);
}

/** The store origin and collection handle out of a pasted link, or null. */
export function parseCollection(input: string): { origin: string; handle: string } | null {
  try {
    const u = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : "https://" + input.trim());
    const m = /\/collections\/([^/?#.]+)/.exec(u.pathname);
    if (!m || !/^https?:$/.test(u.protocol)) return null;
    return { origin: u.origin, handle: m[1] };
  } catch { return null; }
}
