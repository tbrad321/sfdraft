import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: "/",
          destination: "/draft/SaltFork2026",
        },
      ],
    };
  },
};

export default nextConfig;
