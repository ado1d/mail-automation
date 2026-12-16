import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // pdf-parse loads pdfjs-dist, which resolves a worker file at runtime. When
  // bundled, that path points into .next and the file is missing, so the parser
  // fails. Mammoth reads a ZIP at runtime the same way. Keep both on the native
  // Node resolution path instead of the bundle.
  serverExternalPackages: ["pdf-parse", "pdfjs-dist", "mammoth"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
