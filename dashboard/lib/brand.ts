/** أيقونة زمام (للصفحات العامة، ولأي حساب لم يرفع شعارًا) */
export const ZIMAM_FAVICON = '/zimam-fav.png';

/** يضبط أيقونة تبويب المتصفح؛ ينشئ الوسم إن لم يوجد ويزيل نوع الملف القديم حتى لا يتعارض مع الجديد */
export function setFavicon(href: string) {
  if (typeof document === 'undefined') return;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  link.removeAttribute('type');
  link.removeAttribute('sizes');
  link.href = href;
}
