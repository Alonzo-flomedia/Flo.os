import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@flo-os/contracts"],
  poweredByHeader: false,
};

export default config;
