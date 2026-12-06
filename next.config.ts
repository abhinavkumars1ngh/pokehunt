import type { NextConfig } from "next";
import { backendOrigin } from "./src/lib/hosting";
const config: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  async redirects() {
    return [{
      source: "/:path*",
      has: [{ type: "host", value: "pokehunt-abhinav-kumar-singhs-projects\\.vercel\\.app" }],
      destination: "https://pokehunt-anime-realm.vercel.app/:path*",
      permanent: false,
    }];
  },
  async rewrites() {
    const backend = backendOrigin();
    return {
      beforeFiles: backend
        ? [{ source: "/api/:path*", destination: `${backend}/api/:path*` }]
        : [],
      afterFiles: [],
      fallback: [],
    };
  },
  serverExternalPackages: ["pokemon-showdown"],
  async headers() {
    return [
      {
        source: "/sprites/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
      {
        source: "/arenas/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
      {
        source: "/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
};
export default config;
