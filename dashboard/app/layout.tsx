import type { Metadata } from 'next';
import './globals.css';
import AppFrame from '../components/AppFrame';

export const metadata: Metadata = {
  title: 'لوحة التحكم — نقاط البيع',
  // أيقونة زمام هي الافتراضية؛ داخل حساب الشركة تُستبدل بشعارها (انظر applyBranding)
  icons: { icon: '/zimam-fav.png', apple: '/zimam-icon.png' },
};

// يطبّق المظهر المحفوظ قبل الرسم لتفادي وميض الألوان
const themeScript = `try{document.documentElement.setAttribute('data-theme',localStorage.getItem('pos.theme')||'light')}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap" rel="stylesheet" />
      </head>
      <body><AppFrame>{children}</AppFrame></body>
    </html>
  );
}
