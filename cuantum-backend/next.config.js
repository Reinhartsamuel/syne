/** @type {import('next').NextConfig} */
const nextConfig = {
  // output: 'export', // Disabled for Node.js deployment to support dynamic routes
  images: {
    unoptimized: true,
  },
  // Reduce memory usage during build
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  // Optional: Disable SWC minification if Wasm memory errors persist
  // swcMinify: false, 
};

module.exports = nextConfig;
