import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@flo-os/contracts"],
  poweredByHeader: false,
  serverExternalPackages: ["nodemailer"],
};

export default config;
