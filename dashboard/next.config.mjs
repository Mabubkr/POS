/** @type {import('next').NextConfig} */

// على الخادم السحابي تُبنى اللوحة ملفات ثابتة يخدمها الخادم نفسه (رابط واحد للوحة والكاشير)
const nextConfig = {
  reactStrictMode: true,
  ...(process.env.STATIC_EXPORT === '1' ? { output: 'export' } : {}),
};

export default nextConfig;
