/* eslint-disable @next/next/no-img-element */

/** شعار زمام: الأيقونة ثم الكلمة (بيضاء على الخلفيات الداكنة). الأنماط في landing.css */
export default function Brand({ light }: { light?: boolean }) {
  return (
    <>
      <img className="lp-logo-ic" src="/zimam-fav.png" alt="" width={40} height={40} />
      <img className="lp-logo-word" src={light ? '/zimam-word-white.png' : '/zimam-word.png'} alt="" height={26} />
    </>
  );
}
