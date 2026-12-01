'use client';

import Link from 'next/link';
import ReasonsEditor from '../../components/ReasonsEditor';

/** أسباب إلغاء الفاتورة والمرتجع: يختار منها الكاشير بلمسة، وتصل للأجهزة مع المنيو */
export default function OrderReasonsPage() {
  return (
    <ReasonsEditor title="أسباب الإلغاء والمرتجع" only={['ORDER_RETURN', 'ORDER_VOID']}
      intro={<>يختار منها الكاشير سبب المرتجع أو إلغاء الفاتورة بدل الكتابة، فتظهر مجمّعة في تقرير{' '}
        <Link href="/reports?id=62">«الإلغاءات والمرتجعات حسب السبب»</Link>.</>} />
  );
}
