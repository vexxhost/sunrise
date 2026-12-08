/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  deploymentId: process.env.SUNRISE_DEPLOYMENT_ID || undefined,
  logging: {
    fetches: {
      fullUrl: true,
    },
  },
  experimental: {
    // Legacy single-request S3 uploads remain below this ceiling. Multipart
    // parts and Glance image uploads bypass proxy.ts to preserve raw streams.
    proxyClientMaxBodySize: "10mb",
  },
};

module.exports = nextConfig;
