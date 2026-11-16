'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox } from '../../components/Shell';
import Icon from '../../components/Icon';
import { api, imageSrc, put } from '../../lib/api';
import { qrPng, qrSvg } from '../../lib/qr';
import { BannersTab, CategoriesTab, Design, PhonePreview, ProductsTab, ThemeTab } from '../../components/MenuDesign';

type Tab = 'branches' | 'theme' | 'banners' | 'categories' | 'products';
const TABS: [Tab, string][] = [['theme', 'الهوية'], ['banners', 'البانرات'], ['categories', 'الأقسام'], ['products', 'الأصناف والحساسية'], ['branches', 'الفروع ورموز QR']];

interface Data {
  company: { name: string; logoUrl: string | null; menuNote: string | null };
  branches: { id: string; name: string; nameEn: string | null; menuCode: string | null; menuEnabled: boolean }[];
  products: { total: number; incomplete: number };
}

const linkOf = (code: string) => `${window.location.origin}/m?b=${code}`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** بطاقة طاولة للطباعة (A6 قائمة، اثنتان في صفحة A4) */
function printCard(company: Data['company'], branch: string, code: string) {
  const logo = imageSrc(company.logoUrl);
  const card = `
    <section class="card">
      ${logo ? `<img class="logo" src="${esc(new URL(logo, location.href).href)}" alt="">` : ''}
      <h1>${esc(company.name)}</h1>
      <div class="branch">${esc(branch)}</div>
      <div class="qr">${qrSvg(linkOf(code), { size: 260, ecl: 'Q' })}</div>
      <div class="cta">امسح الرمز لعرض المنيو</div>
      <div class="en">Scan for menu</div>
      ${company.menuNote ? `<div class="note">${esc(company.menuNote)}</div>` : ''}
    </section>`;
  const w = window.open('', '_blank');
  if (!w) return alert('اسمح للمتصفح بفتح نافذة جديدة لطباعة البطاقة');
  w.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>بطاقة المنيو — ${esc(branch)}</title>
    <link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700&display=swap" rel="stylesheet">
    <style>
      @page { size: A4; margin: 10mm; }
      body { margin: 0; font-family: 'IBM Plex Sans Arabic', system-ui, sans-serif; color: #17201C; }
      .sheet { display: grid; grid-template-columns: 1fr 1fr; gap: 10mm; }
      .card { border: 1px dashed #C9D0CB; border-radius: 6mm; padding: 9mm 6mm; text-align: center; height: 128mm; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2.5mm; break-inside: avoid; }
      .logo { max-height: 18mm; max-width: 45mm; object-fit: contain; }
      h1 { font-size: 17pt; margin: 0; }
      .branch { color: #5E6A64; font-size: 10.5pt; }
      .qr svg { width: 58mm; height: 58mm; display: block; }
      .cta { font-size: 14pt; font-weight: 700; }
      .en { font-size: 9.5pt; color: #5E6A64; direction: ltr; }
      .note { font-size: 8.5pt; color: #5E6A64; max-width: 70mm; }
      .hint { font: 10pt system-ui; color: #888; text-align: center; margin: 4mm 0 0; }
      @media print { .hint { display: none; } }
    </style></head><body>
    <div class="sheet">${card}${card}</div>
    <p class="hint">بطاقتان في كل صفحة: قصّهما على الخط المنقط وضعهما على الطاولات أو عند الكاشير.</p>
    <script>window.onload = () => setTimeout(() => window.print(), 400);</script>
    </body></html>`);
  w.document.close();
}

export default function MenuQrPage() {
  const [data, setData] = useState<Data | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('theme');
  const [design, setDesign] = useState<Design | null>(null);
  const [version, setVersion] = useState(0);

  const load = useCallback(() => api<Data>('/admin/menu-qr').then(setData).catch((e) => setError(e.message)), []);
  const loadDesign = useCallback(async () => {
    try { setDesign(await api<Design>('/admin/menu-qr/design')); setVersion((v) => v + 1); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { load(); loadDesign(); }, [load, loadDesign]);
  const previewCode = data?.branches.find((b) => b.menuEnabled && b.menuCode)?.menuCode ?? null;

  async function toggle(id: string, enabled: boolean) {
    setBusy(id);
    setError(null);
    try { await put(`/admin/menu-qr/branches/${id}`, { enabled }); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }
  async function download(name: string, code: string) {
    const blob = await qrPng(linkOf(code), 1200);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `QR المنيو — ${name}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }
  async function copy(code: string) {
    try { await navigator.clipboard.writeText(linkOf(code)); setCopied(code); setTimeout(() => setCopied(null), 2000); } catch { /* المتصفح منع النسخ */ }
  }

  return (
    <Shell title="المنيو الإلكتروني (QR)" noExport>
      <ErrorBox error={error} />
      <div className="tabs" role="tablist">
        {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab !== 'branches' && (
        <div className="md-layout">
          <div className="md-main">
            {!design && <div className="empty">جارٍ التحميل…</div>}
            {design && tab === 'theme' && <ThemeTab d={design} reload={loadDesign} />}
            {design && tab === 'banners' && <BannersTab d={design} reload={loadDesign} />}
            {design && tab === 'categories' && <CategoriesTab d={design} reload={loadDesign} />}
            {design && tab === 'products' && <ProductsTab d={design} reload={loadDesign} />}
          </div>
          <aside className="md-side">
            <PhonePreview code={previewCode} version={version} />
            {tab === 'products' && <button className="btn small mt" onClick={() => setVersion((v) => v + 1)}>تحديث المعاينة</button>}
          </aside>
        </div>
      )}
      {tab === 'branches' && <>
      <p className="muted" style={{ marginTop: 0, maxWidth: 820 }}>
        لكل فرع رابط ثابت ورمز QR يمسحه العميل بجواله فيرى المنيو بنفس المنتجات والأسعار التي يبيع بها الكاشير في هذا الفرع،
        مع الصور والوصف والسعرات والإضافات. أي تعديل في المنتجات أو الأسعار يظهر في المنيو خلال دقيقة، دون طباعة رمز جديد.
      </p>
      {data && data.products.incomplete > 0 && (
        <div className="warn-box">
          {data.products.incomplete} من {data.products.total} منتج بلا صورة أو بلا سعرات حرارية.
          المنيو يعمل بدونها، لكن الصور والسعرات تجعله أوضح للعميل (والسعرات مطلوبة في قوائم المطاعم والمقاهي في المملكة).{' '}
          <Link href="/products">إكمالها من المنتجات</Link>
        </div>
      )}

      <div className="qr-grid mt">
        {data?.branches.map((b) => (
          <section key={b.id} className={`card qr-card ${b.menuEnabled ? '' : 'off'}`}>
            <div className="card-head">
              <h2>{b.name}</h2>
              <label className="switch" title={b.menuEnabled ? 'إيقاف المنيو' : 'تفعيل المنيو'}>
                <input type="checkbox" checked={b.menuEnabled} disabled={busy === b.id} onChange={(e) => toggle(b.id, e.target.checked)} />
                <span>{b.menuEnabled ? 'مفعّل' : 'متوقف'}</span>
              </label>
            </div>
            {b.menuCode ? (
              <>
                <div className="qr-box" aria-label={`رمز QR لمنيو ${b.name}`} dangerouslySetInnerHTML={{ __html: qrSvg(linkOf(b.menuCode), { size: 180 }) }} />
                <div className="share-row">
                  <input dir="ltr" readOnly value={linkOf(b.menuCode)} onFocus={(e) => e.target.select()} />
                </div>
                <div className="row-actions qr-actions">
                  <button className="btn small" onClick={() => copy(b.menuCode!)}><Icon name="copy" size={15} /> {copied === b.menuCode ? 'تم النسخ' : 'نسخ الرابط'}</button>
                  <a className="btn small" href={linkOf(b.menuCode)} target="_blank" rel="noreferrer">معاينة</a>
                  <button className="btn small" onClick={() => download(b.name, b.menuCode!)}><Icon name="download" size={15} /> صورة QR</button>
                  <button className="btn small primary" onClick={() => printCard(data.company, b.name, b.menuCode!)}>طباعة بطاقة الطاولة</button>
                </div>
                {!b.menuEnabled && <p className="small warn-text" style={{ margin: 0 }}>المنيو متوقف: من يمسح الرمز يرى «المنيو غير متاح». الرمز المطبوع يبقى صالحًا عند إعادة التفعيل.</p>}
              </>
            ) : (
              <p className="muted small">فعّل المنيو لهذا الفرع ليُنشأ رابطه ورمزه.</p>
            )}
          </section>
        ))}
      </div>

      </>}
    </Shell>
  );
}
