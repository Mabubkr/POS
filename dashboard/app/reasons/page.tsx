'use client';

import Link from 'next/link';
import ReasonsEditor from '../../components/ReasonsEditor';

export default function ReasonsPage() {
  return (
    <ReasonsEditor title="أسباب النقص والرفض" only={['RECEIPT_SHORT']}
      intro={<>يختار منها الكاشير ومستلم التوريد سبب النقص أو الرفض بلمسة بدل الكتابة، فتظهر مجمّعة في تقرير{' '}
        <Link href="/reports?id=57">«المرفوض والناقص عند الاستلام»</Link>.</>} />
  );
}
