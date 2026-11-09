'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import Shell from '../../components/Shell';
import Icon from '../../components/Icon';
import { ALL_ITEMS, useFrame } from '../../components/AppFrame';
import { canAny, hasFeature } from '../../lib/api';
import { GUIDE, GuideSection } from '../../lib/guide';

const norm = (s: string) => s.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').toLowerCase();
const text = (s: GuideSection) => norm([s.title, s.intro, ...(s.steps ?? []), ...(s.tips ?? [])].join(' '));

export default function GuidePage() {
  const { session } = useFrame();
  const [q, setQ] = useState('');
  const [active, setActive] = useState<string | null>(null);

  // الأقسام التي تخص شاشات خارج صلاحيات المستخدم أو باقته لا تظهر
  const sections = useMemo(() => GUIDE.filter((s) => {
    if (!s.paths?.length) return true;
    return s.paths.some((p) => {
      const item = ALL_ITEMS.find((i) => i.href === p);
      return !item || (canAny(session, item.perm) && hasFeature(session, item.feature));
    });
  }), [session]);

  const shown = useMemo(() => {
    const words = norm(q).split(/\s+/).filter(Boolean);
    return words.length ? sections.filter((s) => words.every((w) => text(s).includes(w))) : sections;
  }, [q, sections]);
  const groups = useMemo(() => [...new Set(shown.map((s) => s.group))], [shown]);

  // فتح القسم من الرابط (#id) عند الوصول من زر المساعدة
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) return;
    setActive(id);
    setTimeout(() => document.getElementById(`g-${id}`)?.scrollIntoView({ block: 'start' }), 50);
  }, []);

  return (
    <Shell title="دليل الاستخدام" noExport>
      <div className="guide">
        <aside className="guide-toc" aria-label="أقسام الدليل">
          <label className="guide-search">
            <Icon name="search" size={16} />
            <input type="search" placeholder="ابحث في الدليل…" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          {groups.map((g) => (
            <div key={g}>
              <div className="toc-group">{g}</div>
              {shown.filter((s) => s.group === g).map((s) => (
                <a key={s.id} href={`#${s.id}`} className={active === s.id ? 'on' : ''}
                  onClick={(e) => { e.preventDefault(); setActive(s.id); history.replaceState(null, '', `#${s.id}`); document.getElementById(`g-${s.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>
                  {s.title}
                </a>
              ))}
            </div>
          ))}
        </aside>
        <div className="guide-body">
          {!shown.length && <div className="card empty">لا توجد نتائج لـ «{q}». جرّب كلمة أخرى، أو اسألنا من <Link href="/support">الدعم الفني</Link>.</div>}
          {shown.map((s) => (
            <article key={s.id} id={`g-${s.id}`} className={`card guide-sec ${active === s.id ? 'flash' : ''}`}>
              <div className="card-head">
                <div>
                  <div className="crumb">{s.group}</div>
                  <h2>{s.title}</h2>
                </div>
                {s.paths?.[0] && <Link className="btn small" href={s.paths[0]}>فتح الشاشة</Link>}
              </div>
              <p>{s.intro}</p>
              {s.steps && <ol className="guide-steps">{s.steps.map((x, i) => <li key={i}>{x}</li>)}</ol>}
              {s.tips && <ul className="guide-tips">{s.tips.map((x, i) => <li key={i}>{x}</li>)}</ul>}
            </article>
          ))}
          <p className="faint small">لم تجد ما تبحث عنه؟ <Link href="/support">افتح تذكرة دعم</Link> وسنرد عليك.</p>
        </div>
      </div>
    </Shell>
  );
}
