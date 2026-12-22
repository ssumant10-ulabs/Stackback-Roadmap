"use client";
import { useEffect, useState } from "react";
import { madeShort, shortLink } from "@/lib/shortlink";

/** "Open" for the labs: a real link, so every browser opens it from the click (the in-app
 *  browser and Safari block a tab that is opened blank and pointed somewhere later).
 *  It points at the long preview link, and at the short link once one exists for these
 *  settings: hovering or focusing it makes one, so it is usually ready by the click. */
export default function OpenLink({ kind, page, code, longUrl, short = true }: {
  kind: "w" | "l"; page: string; code: string; longUrl: string; short?: boolean;
}) {
  const [href, setHref] = useState(longUrl);
  useEffect(() => { setHref((short && madeShort(kind, page, code)) || longUrl); }, [kind, page, code, longUrl, short]);
  const warm = () => {
    if (!short || madeShort(kind, page, code)) return;
    void shortLink(kind, page, code, longUrl).then((u) => { if (u !== longUrl) setHref(u); });
  };
  return (
    <a className="hc-btn ghost hc-openlink" href={href} target="_blank" rel="noopener noreferrer"
      onPointerEnter={warm} onFocus={warm}>Open</a>
  );
}
