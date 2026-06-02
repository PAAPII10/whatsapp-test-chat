/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep native/binary packages out of the server bundle so their internal
  // __dirname-based paths (e.g. ffmpeg-static's binary) resolve correctly.
  serverExternalPackages: ["ffmpeg-static", "sharp"],
};

export default nextConfig;
