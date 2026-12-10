import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";
import type { NextConfig } from "next";

// Gives `getCloudflareContext()` a local D1 binding while `next dev` runs.
initOpenNextCloudflareForDev();

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  experimental: { cpus: 1 },
  transpilePackages: ["@platform/contracts", "@platform/prompt", "@platform/sites"],
  images: { unoptimized: true },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
          // Same-origin, not DENY: the app frames its own pages (the content manager frames the
          // editor, and the design window frames a preview document). DENY made Chrome replace
          // those frames with "app.weareheadless.com refused to connect". Another site still
          // cannot frame us.
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
};

export default nextConfig;
