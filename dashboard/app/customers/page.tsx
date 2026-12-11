'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, del, post, put } from '../../lib/api';
import JoinCard, { DEFAULT_JOIN_COLOR } from '../../components/JoinCard';
import { qrPng, qrSvg } from '../../lib/qr';

interface Customer { id: string; name: string | null; phone: string; loyaltyPoints: number; marketingConsent?: boolean; joinedVia?: string | null; createdAt: string }
interface Entry { id: string; kind: string; points: number; note: string | null; orderId: string | null; createdAt: string }
interface List { rows: Customer[]; total: number; page: number; pageSize: number }

const KIND: Record<string, string> = { EARN: 'نقاط طلب', REVERSE_VOID: 'عكس إلغاء', REVERSE_REFUND: 'عكس استرجاع', ADJUST: 'تسوية' };
const date = (s: string) => new Date(s).toLocaleString('ar-SA-u-nu-latn', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

function CustomersTab() {
  const [data, setData] = useState<List | null>(null);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ customer: Customer; entries: Entry[] } | null>(null);
  const [adj, setAdj] = useState({ points: '', note: '' });
  const [adjError, setAdjError] = useState<string | null>(null);

  const load = useCallback(() => api<List>(`/admin/customers?page=${page}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`)
    .then((d) => { setData(d); setError(null); }).catch((e) => setError(e.message)), [page, q]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);

  const show = (id: string) => api<{ customer: Customer; entries: Entry[] }>(`/admin/customers/${id}`).then((d) => { setOpen(d); setAdj({ points: '', note: '' }); setAdjError(null); }).catch((e) => setError(e.message));
  const adjust = async () => {
    if (!open) return;
    try {
      await post(`/admin/customers/${open.customer.id}/adjust`, { points: Math.trunc(Number(adj.points)), note: adj.note });
      await show(open.customer.id);
      await load();
    } catch (e) {
      setAdjError((e as Error).message);
    }
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <>
      <ErrorBox error={error} />
      <div className="toolbar">
        <input placeholder="بحث بالجوال أو الاسم" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} style={{ maxWidth: 320 }} />
        {data && <span className="faint small">{data.total.toLocaleString('en')} عميل</span>}
      </div>
      {!data ? <div className="empty">جارٍ التحميل…</div> : data.rows.length === 0 ? (
        <div className="card empty">لا عملاء بعد. فعّل الولاء من تبويب «البرنامج»، ثم يُسجَّل العميل تلقائيًا حين يُدخل الكاشير جواله عند الدفع.</div>
      ) : (
        <div className="table-scroll">
          <table>
            <thead><tr><th>الجوال</th><th>الاسم</th><th>النقاط</th><th>العروض</th><th>منذ</th></tr></thead>
            <tbody>
              {data.rows.map((c) => (
                <tr key={c.id} onClick={() => show(c.id)} style={{ cursor: 'pointer' }}>
                  <td dir="ltr" style={{ textAlign: 'start' }}>{c.phone}</td>
                  <td>{c.name ?? <span className="faint">—</span>}</td>
                  <td><strong>{c.loyaltyPoints.toLocaleString('en')}</strong></td>
                  <td className="small">{c.marketingConsent ? 'موافق' : <span className="faint">—</span>}</td>
                  <td className="faint small">{date(c.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && pages > 1 && (
        <div className="toolbar" style={{ marginTop: 12 }}>
          <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>السابق</button>
          <span className="small">{page} / {pages}</span>
          <button className="btn small" disabled={page >= pages} onClick={() => setPage(page + 1)}>التالي</button>
        </div>
      )}

      {open && (
        <Modal title={`${open.customer.name ?? 'عميل'} · ${open.customer.phone}`} onClose={() => setOpen(null)}
          footer={<button className="btn" onClick={() => setOpen(null)}>إغلاق</button>}>
          <p style={{ marginTop: 0 }}>الرصيد الحالي: <strong>{open.customer.loyaltyPoints.toLocaleString('en')}</strong> نقطة</p>
          <div className="fields">
            <label>تسوية يدوية (موجب يضيف وسالب يخصم)
              <input type="number" dir="ltr" value={adj.points} onChange={(e) => setAdj({ ...adj, points: e.target.value })} />
            </label>
            <label>السبب (يُسجَّل في الدفتر)
              <input value={adj.note} onChange={(e) => setAdj({ ...adj, note: e.target.value })} maxLength={200} />
            </label>
            <ErrorBox error={adjError} />
            <div><button className="btn primary" disabled={!Number(adj.points) || !adj.note.trim()} onClick={adjust}>تسجيل التسوية</button></div>
          </div>
          <h4>سجل النقاط</h4>
          {open.entries.length === 0 ? <p className="faint small">لا حركات بعد.</p> : (
            <div className="table-scroll" style={{ maxHeight: 260 }}>
              <table>
                <thead><tr><th>الحركة</th><th>النقاط</th><th>ملاحظة</th><th>الوقت</th></tr></thead>
                <tbody>
                  {open.entries.map((e) => (
                    <tr key={e.id}>
                      <td>{KIND[e.kind] ?? e.kind}</td>
                      <td dir="ltr" style={{ textAlign: 'start', color: e.points < 0 ? 'var(--danger)' : undefined }}>{e.points > 0 ? `+${e.points}` : e.points}</td>
                      <td className="small">{e.note ?? ''}</td>
                      <td className="faint small">{date(e.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}

interface Design {
  name: string; logoUrl: string | null; loyaltyEnabled: boolean; loyaltyEarnPerSar: number; loyaltyJoinCode: string | null;
  loyaltyColor: string | null; loyaltyDark: boolean; loyaltyCoverUrl: string | null; loyaltyTitle: string | null; loyaltySubtitle: string | null; loyaltyPerks: string | null;
}

/** تفعيل البرنامج وقاعدة النقاط */
function ProgramTab({ d, reload }: { d: Design; reload: () => Promise<void> }) {
  const [on, setOn] = useState(d.loyaltyEnabled);
  const [perSar, setPerSar] = useState(d.loyaltyEarnPerSar);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true); setError(null); setSaved(false);
    try { await put('/admin/company', { loyaltyEnabled: on, loyaltyEarnPerSar: Math.max(1, Math.floor(perSar) || 1) }); await reload(); setSaved(true); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="card" style={{ maxWidth: 640 }}>
      <h2>برنامج الولاء</h2>
      <div className="fields">
        <label className="inline check">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
          تفعيل نقاط الولاء: يطلب الكاشير جوال العميل (اختياريًا) ويسجّل نقاط الطلب على حسابه
        </label>
        {on && (
          <label style={{ maxWidth: 320 }}>نقاط لكل ريال يدفعه العميل
            <input type="number" min={1} max={100} value={perSar} onChange={(e) => setPerSar(Number(e.target.value))} />
          </label>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          تُحسب النقاط من إجمالي الطلب بالريال الكامل، وتصلح في كل فروع المنشأة. إلغاء الطلب أو استرجاعه يعكس نقاطه.
          يصل التفعيل للأجهزة خلال دقائق. يمكن للعميل أيضًا تسجيل نفسه بمسح QR من تبويب «صفحة الانضمام».
        </p>
      </div>
      <ErrorBox error={error} />
      {saved && <div className="ok-box">تم الحفظ</div>}
      <button className="btn primary" disabled={busy} onClick={save}>حفظ</button>
    </div>
  );
}

const perksOf = (t: string) => t.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 4);

/** تصميم صفحة الانضمام (مثل المنيو الإلكتروني) + رابطها وQR ومعاينة حيّة */
function JoinTab({ d, reload }: { d: Design; reload: () => Promise<void> }) {
  const [f, setF] = useState({ color: d.loyaltyColor ?? '', dark: d.loyaltyDark, title: d.loyaltyTitle ?? '', subtitle: d.loyaltySubtitle ?? '', perks: d.loyaltyPerks ?? '' });
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const link = d.loyaltyJoinCode ? `${window.location.origin}/j?c=${d.loyaltyJoinCode}` : null;
  const live = d.loyaltyEnabled && !!link;

  const save = async () => {
    setBusy(true); setError(null); setSaved(false);
    try { await put('/admin/loyalty-design', { color: f.color || null, dark: f.dark, title: f.title, subtitle: f.subtitle, perks: perksOf(f.perks).join('\n') }); await reload(); setSaved(true); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const cover = async (file?: File) => {
    if (!file) return;
    setBusy(true); setError(null);
    try { const fd = new FormData(); fd.append('file', file); await api('/admin/loyalty-design/cover', { method: 'POST', body: fd }); await reload(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const removeCover = async () => { try { await del('/admin/loyalty-design/cover'); await reload(); } catch (e) { setError((e as Error).message); } };
  const download = async () => {
    if (!link) return;
    const blob = await qrPng(link, 1200);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'QR انضمام العملاء.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  return (
    <div className="md-layout">
      <div className="md-main">
        {!d.loyaltyEnabled && <div className="warn-box">البرنامج غير مفعّل: الرابط لا يعمل للعملاء قبل تفعيله من تبويب «البرنامج».</div>}
        <div className="card">
          <h2>الرابط وQR</h2>
          {link && (
            <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
              <div aria-label="رمز QR لانضمام العملاء" style={{ width: 130, height: 130 }} dangerouslySetInnerHTML={{ __html: qrSvg(link, { size: 130 }) }} />
              <div style={{ minWidth: 220, flex: 1 }}>
                <p className="muted small" style={{ margin: '0 0 8px', wordBreak: 'break-all' }} dir="ltr">{link}</p>
                <p className="muted small" style={{ margin: '0 0 8px' }}>اطبعه على الطاولات أو الإيصال أو الكاونتر؛ العميل يمسحه ويسجّل جواله بلا تطبيق.</p>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button className="btn small" onClick={download}>تنزيل QR</button>
                  <button className="btn small" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* المتصفح منع النسخ */ } }}>{copied ? 'تم النسخ' : 'نسخ الرابط'}</button>
                  {live && <a className="btn small" href={link} target="_blank" rel="noreferrer">فتح الصفحة</a>}
                </div>
              </div>
            </div>
          )}
        </div>
        <div className="card mt">
          <h2>التصميم</h2>
          <div className="fields">
            <label>العنوان<input maxLength={60} placeholder="انضم لبرنامج الولاء" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
            <label>النص التعريفي<input maxLength={140} placeholder="اجمع نقاطًا على كل طلب، تصلح في كل فروعنا." value={f.subtitle} onChange={(e) => setF({ ...f, subtitle: e.target.value })} /></label>
            <label>المزايا (سطر لكل ميزة، حتى 4)
              <textarea rows={4} maxLength={300} placeholder={'نقطة على كل ريال\nقهوة مجانية كل 10 طلبات\nعروض خاصة لأعضاء البرنامج'} value={f.perks} onChange={(e) => setF({ ...f, perks: e.target.value })} />
            </label>
            <div>
              <strong className="small">اللون</strong>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 4 }}>
                <input type="color" value={f.color || DEFAULT_JOIN_COLOR} onChange={(e) => setF({ ...f, color: e.target.value })} style={{ width: 48, height: 36, padding: 2 }} aria-label="اللون الرئيسي" />
                <span className="muted small" dir="ltr">{f.color || DEFAULT_JOIN_COLOR}</span>
                {f.color && <button className="btn ghost small" onClick={() => setF({ ...f, color: '' })}>الافتراضي</button>}
              </div>
            </div>
            <label className="inline check"><input type="checkbox" checked={f.dark} onChange={(e) => setF({ ...f, dark: e.target.checked })} /> النمط الداكن</label>
            <div>
              <strong className="small">صورة الغلاف</strong>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4, flexWrap: 'wrap' }}>
                <label className="btn small">{d.loyaltyCoverUrl ? 'تغيير الغلاف' : 'رفع غلاف'}
                  <input type="file" hidden accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(e) => cover(e.target.files?.[0])} />
                </label>
                {d.loyaltyCoverUrl && <button className="btn ghost small" onClick={removeCover}>حذف الغلاف</button>}
                <span className="muted small">JPG أو PNG أو WEBP حتى 4 ميجابايت. الشعار من «بيانات المنشأة».</span>
              </div>
            </div>
          </div>
          <ErrorBox error={error} />
          {saved && <div className="ok-box">تم الحفظ</div>}
          <button className="btn primary" disabled={busy} onClick={save}>حفظ التصميم</button>
        </div>
      </div>
      <aside className="md-side">
        <div className="join-frame" aria-label="معاينة صفحة الانضمام">
          <JoinCard preview info={{ name: d.name, logoUrl: d.logoUrl, color: f.color || null, dark: f.dark, coverUrl: d.loyaltyCoverUrl, title: f.title, subtitle: f.subtitle, perks: perksOf(f.perks) }} />
        </div>
        <p className="muted small" style={{ textAlign: 'center' }}>معاينة حيّة قبل الحفظ</p>
      </aside>
    </div>
  );
}

/** العملاء المسجَّلون وأرصدتهم، قاعدة البرنامج، وصفحة انضمام العملاء بالـQR: في صفحة واحدة */
export default function CustomersPage() {
  const [tab, setTab] = useState<'customers' | 'program' | 'join'>('customers');
  const [d, setD] = useState<Design | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => api<Design>('/admin/loyalty-design').then((x) => { setD(x); setError(null); }).catch((e) => setError(e.message)), []);
  useEffect(() => { reload(); }, [reload]);
  const TABS: [typeof tab, string][] = [['customers', 'العملاء'], ['program', 'البرنامج'], ['join', 'صفحة الانضمام (QR)']];
  return (
    <Shell title="العملاء والولاء">
      <div className="tabs" role="tablist">
        {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'customers' && <CustomersTab />}
      {tab !== 'customers' && <ErrorBox error={error} />}
      {tab !== 'customers' && !d && !error && <div className="empty">جارٍ التحميل…</div>}
      {d && tab === 'program' && <ProgramTab d={d} reload={reload} />}
      {d && tab === 'join' && <JoinTab d={d} reload={reload} />}
    </Shell>
  );
}
