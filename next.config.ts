import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* Hand-built merchant previews: clean /w/ address for a static page in public/widget-lab/share. */
  async rewrites() {
    return { beforeFiles: [{ source: "/w/setu-card", destination: "/widget-lab/share/setu-card.html" }], afterFiles: [], fallback: [] };
  },
};

export default nextConfig;
