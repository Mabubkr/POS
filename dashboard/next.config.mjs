/** @type {import('next').NextConfig} */

// على الخادم السحابي تُبنى اللوحة ملفات ثابتة يخدمها الخادم نفسه (رابط واحد للوحة والكاشير)
const nextConfig = {
  reactStrictMode: true,
  ...(process.env.STATIC_EXPORT === '1' ? { output: 'export' } : {}),
  // مجلد بناء بديل (مثل بناء الاختبارات على جهاز يشغّل next start من .next في نفس الوقت)؛ البناء الثابت يخرج إليه بدل out
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
};

export default nextConfig;
