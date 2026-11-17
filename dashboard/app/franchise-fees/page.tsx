'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, post, put, sar } from '../../lib/api';
import { esc } from '../../lib/exportTables';

interface BranchFee {
  branchId: string; code: string | null; name: string; invoices: number; sales: number; refunds: number; net: number;
  royalty: number; marketingBase: number; marketing: number; reached: boolean;
  /** فرع انتقلت ملكيته خلال الفترة: أيام ملكية هذه الشركة وحد الدعاية المتناسب */
  owned?: { from: string; to: string }[]; threshold?: number | null;
}
interface Statement {
  franchisee: { id: string; code: string; name: string; nameEn: string | null; vatNumber: string | null; crNumber: string | null };
  period: string; label: string; start: string; end: string; complete: boolean;
  royaltyBp: number; marketingBp: number; threshold: number | null;
  branches: BranchFee[]; netSales: number; royalty: number; marketing: number; subtotal: number; vat: number; total: number;
}
interface Row extends Statement {
  isActive: boolean;
  issued: { id: string; number: string; issuedAt: string; sapInvoiceNo: string | null; snapshot: Statement; lateDiff: number } | null;
}
interface Resp {
  month: string; feeVatBp: number;
  company: { name: string; nameEn: string | null; vatNumber: string | null; crNumber: string | null; logoUrl: string | null };
  rows: Row[];
}

const pct = (bp: number) => `${(bp / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
const prevMonth = () => {
  const d = new Date(Date.now() + 3 * 3600_000);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
};
const dt = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Riyadh' });

export default function FranchiseFeesPage() {
  const [month, setMonth] = useState(prevMonth());
  const [data, setData] = useState<Resp | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api<Resp>(`/admin/franchise-fees?month=${month}`).then(setData).catch((e) => setError(e.message)).finally(() => setLoading(false));
  }, [month]);
  useEffect(() => { load(); }, [load]);

  const rows = (data?.rows ?? []).filter((r) => r.isActive || r.netSales || r.issued);
  const shown = (r: Row) => r.issued?.snapshot ?? r;
  const tot = rows.reduce((t, r) => {
    const s = shown(r);
    return { net: t.net + s.netSales, royalty: t.royalty + s.royalty, marketing: t.marketing + s.marketing, vat: t.vat + s.vat, total: t.total + s.total, issued: t.issued + (r.issued ? 1 : 0) };
  }, { net: 0, royalty: 0, marketing: 0, vat: 0, total: 0, issued: 0 });
  const current = rows.find((r) => r.franchisee.id === open);

  return (
    <Shell title="مستحقات الامتياز" exportInfo={`شهر ${month}`}>
      <div className="toolbar">
        <label className="inline">الشهر <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
        {loading && <span className="muted small">جارٍ الحساب…</span>}
      </div>
      <p className="muted small" style={{ marginTop: 0 }}>
        الإتاوة = نسبتها × صافي مبيعات الفرع قبل الضريبة (بعد المرتجع). الدعاية والإعلان = نسبتها × كامل صافي مبيعات الفرع إذا بلغ حد الفترة، وإلا لا شيء.
        النسب والحد والفترة (شهرية أو ربعية) من إعدادات كل شركة امتياز في «الفروع ← شركات الامتياز». تُضاف ضريبة القيمة المضافة {data ? pct(data.feeVatBp) : ''} على المستحقات.
      </p>
      <ErrorBox error={open ? null : error} />

      <section className="kpis">
        <div className="kpi"><span className="kpi-label">صافي مبيعات فروع الامتياز</span><strong className="kpi-value">{sar(tot.net)}</strong></div>
        <div className="kpi"><span className="kpi-label">الإتاوة</span><strong className="kpi-value">{sar(tot.royalty)}</strong></div>
        <div className="kpi"><span className="kpi-label">الدعاية والإعلان</span><strong className="kpi-value">{sar(tot.marketing)}</strong></div>
        <div className="kpi"><span className="kpi-label">المستحق شامل الضريبة</span><strong className="kpi-value">{sar(tot.total)}</strong><span className="muted small">ضريبة {sar(tot.vat)}</span></div>
        <div className="kpi"><span className="kpi-label">الكشوف الصادرة</span><strong className="kpi-value">{tot.issued} من {rows.length}</strong></div>
      </section>

      <div className="card mt">
        <table>
          <thead>
            <tr>
              <th>الكود</th><th>شركة الامتياز</th><th>الفترة</th><th>الفروع</th><th>صافي المبيعات</th><th>الإتاوة</th>
              <th>حد الدعاية</th><th>الدعاية</th><th>الضريبة</th><th>المستحق</th><th>الكشف</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const s = shown(r);
              const reached = s.branches.filter((b) => b.reached).length;
              return (
                <tr key={r.franchisee.id} className="clickable" onClick={() => setOpen(r.franchisee.id)}>
                  <td className="mono">{r.franchisee.code}</td>
                  <td><strong>{r.franchisee.name}</strong>{!r.isActive && <span className="muted small"> (موقوفة)</span>}</td>
                  <td className="small">{s.label}{!r.complete && <div className="muted small">لم تنتهِ</div>}</td>
                  <td>{s.branches.length}</td>
                  <td>{sar(s.netSales)}</td>
                  <td>{sar(s.royalty)} <span className="muted small">{pct(s.royaltyBp)}</span></td>
                  <td className="small">
                    {s.threshold == null ? 'بلا حد' : `${reached} من ${s.branches.length} بلغ ${sar(s.threshold)}`}
                  </td>
                  <td>{sar(s.marketing)} <span className="muted small">{pct(s.marketingBp)}</span></td>
                  <td>{sar(s.vat)}</td>
                  <td><strong>{sar(s.total)}</strong></td>
                  <td>
                    {r.issued
                      ? <><span className="badge b-ok">{r.issued.number}</span>{r.issued.sapInvoiceNo && <div className="muted small">SAP {r.issued.sapInvoiceNo}</div>}
                        {r.issued.lateDiff !== 0 && <div className="warn-text small">فرق لاحق {sar(r.issued.lateDiff)}</div>}</>
                      : <span className={`badge ${r.complete ? 'b-warn' : 'b-wait'}`}>{r.complete ? 'جاهز للإصدار' : 'تقديري'}</span>}
                  </td>
                </tr>
              );
            })}
            {data && !rows.length && <tr><td colSpan={11} className="muted">لا توجد شركات امتياز. أضفها من «الفروع ← شركات الامتياز» واربط بها فروعها.</td></tr>}
          </tbody>
        </table>
      </div>

      {current && data && (
        <StatementModal row={current} company={data.company} feeVatBp={data.feeVatBp} month={month}
          onClose={() => setOpen(null)} onChanged={load} />
      )}
    </Shell>
  );
}

function StatementModal({ row, company, feeVatBp, month, onClose, onChanged }: {
  row: Row; company: Resp['company']; feeVatBp: number; month: string; onClose: () => void; onChanged: () => void;
}) {
  const s = row.issued?.snapshot ?? row;
  const [sapNo, setSapNo] = useState(row.issued?.sapInvoiceNo ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try { await fn(); onChanged(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const print = () => {
    const w = window.open('', '_blank', 'width=900,height=1000');
    if (!w || !ref.current) return;
    w.document.write(`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${esc(row.issued?.number ?? 'كشف مستحقات')} — ${esc(row.franchisee.name)}</title>
      <style>
        body{font-family:Tahoma,Arial,sans-serif;margin:32px;color:#111;font-size:13px}
        h1{font-size:20px;margin:0 0 4px} h2{font-size:14px;margin:18px 0 6px}
        table{width:100%;border-collapse:collapse;margin-top:6px} th,td{border:1px solid #bbb;padding:6px 8px;text-align:right}
        th{background:#f1f3f5} .num{text-align:left;direction:ltr} .muted{color:#666} .grid{display:flex;gap:24px;justify-content:space-between}
        .grid>div{flex:1;border:1px solid #ddd;padding:10px;border-radius:6px} .tot td{font-weight:bold;background:#fafafa}
        .no-print{display:none}
      </style></head><body>${ref.current.innerHTML}<script>window.onload=()=>{window.print()}</script></body></html>`);
    w.document.close();
  };

  return (
    <Modal title={`كشف مستحقات — ${row.franchisee.name}`} onClose={onClose} size="wide" exportName={`${row.issued?.number ?? 'كشف'}-${row.franchisee.code}`}
      footer={<>
        <ErrorBox error={error} />
        {!row.issued && row.complete && (
          <button className="btn primary" disabled={busy} onClick={() => act(async () => {
            const r = await post<{ warning?: string | null }>('/admin/franchise-fees/issue', { month, franchiseeId: row.franchisee.id });
            if (r.warning) alert(r.warning);
          })}>إصدار الكشف</button>
        )}
        {row.issued && (
          <>
            <input placeholder="رقم فاتورة SAP" value={sapNo} onChange={(e) => setSapNo(e.target.value)} style={{ width: 150 }} dir="ltr" />
            <button className="btn" disabled={busy || sapNo === (row.issued.sapInvoiceNo ?? '')}
              onClick={() => act(() => put(`/admin/franchise-fees/${row.issued!.id}/sap`, { sapInvoiceNo: sapNo }))}>حفظ رقم SAP</button>
            <button className="btn danger" disabled={busy} onClick={() => {
              const reason = prompt('سبب إلغاء الكشف (لإعادة إصداره بأرقام محدثة):');
              if (reason && reason.trim().length >= 3) act(() => api(`/admin/franchise-fees/${row.issued!.id}`, { method: 'DELETE', body: JSON.stringify({ reason }) }));
            }}>إلغاء الكشف</button>
          </>
        )}
        <button className="btn" onClick={print}>طباعة / PDF</button>
        <button className="btn" onClick={onClose}>إغلاق</button>
      </>}>
      {!row.complete && <p className="warn-text small">الفترة لم تنتهِ بعد: الأرقام تقديرية حتى آخر يوم فيها، ويُصدر الكشف بعد انتهائها.</p>}
      {row.issued && row.issued.lateDiff !== 0 && (
        <p className="warn-text small">
          وصلت مبيعات أو مرتجعات بعد إصدار الكشف فغيّرت المستحق بمقدار {sar(row.issued.lateDiff)}. الكشف الصادر ثابت؛ ألغِه وأعد إصداره إن أردت اعتماد الأرقام الحالية.
        </p>
      )}
      <div ref={ref} className="statement">
        <div className="grid statement-head">
          <div>
            <h1>كشف مستحقات الامتياز</h1>
            <div>{row.issued ? <>رقم الكشف <strong dir="ltr">{row.issued.number}</strong> · تاريخ الإصدار {dt(row.issued.issuedAt)}</> : <span className="muted">مسودة غير صادرة</span>}</div>
            <div>الفترة: <strong>{s.label}</strong> <span className="muted" dir="ltr">({s.start} → {s.end})</span></div>
          </div>
          <div>
            <strong>من: {company.name}</strong>
            {company.vatNumber && <div>الرقم الضريبي: <span dir="ltr">{company.vatNumber}</span></div>}
            {company.crNumber && <div>السجل التجاري: <span dir="ltr">{company.crNumber}</span></div>}
          </div>
          <div>
            <strong>إلى: {s.franchisee.name}</strong> <span className="muted">({s.franchisee.code})</span>
            {s.franchisee.vatNumber && <div>الرقم الضريبي: <span dir="ltr">{s.franchisee.vatNumber}</span></div>}
            {s.franchisee.crNumber && <div>السجل التجاري: <span dir="ltr">{s.franchisee.crNumber}</span></div>}
          </div>
        </div>

        <h2>المبيعات والمستحقات حسب الفرع</h2>
        <table>
          <thead>
            <tr><th>الفرع</th><th>الفواتير</th><th>المبيعات</th><th>المرتجع</th><th>صافي المبيعات</th><th>الإتاوة {pct(s.royaltyBp)}</th><th>بلغ حد الدعاية</th><th>الدعاية {pct(s.marketingBp)}</th></tr>
          </thead>
          <tbody>
            {s.branches.map((b) => (
              <tr key={b.branchId}>
                <td>
                  {b.code ? <span className="mono">{b.code} · </span> : null}{b.name}
                  {b.owned && <div className="muted small">جزء من الفترة: {b.owned.map((w) => `${w.from} ← ${w.to}`).join('، ')}</div>}
                </td>
                <td className="num">{b.invoices.toLocaleString('en-US')}</td>
                <td className="num">{sar(b.sales)}</td>
                <td className="num">{b.refunds ? sar(-b.refunds) : '—'}</td>
                <td className="num"><strong>{sar(b.net)}</strong></td>
                <td className="num">{sar(b.royalty)}</td>
                <td>{s.threshold == null ? '—' : b.reached ? 'نعم' : `لا (${Math.round((b.net / ((b.owned ? b.threshold : s.threshold) || 1)) * 100)}%)`}{b.owned && b.threshold != null && <div className="muted small">الحد المتناسب {sar(b.threshold)}</div>}</td>
                <td className="num">{sar(b.marketing)}</td>
              </tr>
            ))}
            <tr className="tot">
              <td>الإجمالي</td>
              <td className="num">{s.branches.reduce((x, b) => x + b.invoices, 0).toLocaleString('en-US')}</td>
              <td className="num">{sar(s.branches.reduce((x, b) => x + b.sales, 0))}</td>
              <td className="num">{s.branches.some((b) => b.refunds) ? sar(-s.branches.reduce((x, b) => x + b.refunds, 0)) : '—'}</td>
              <td className="num">{sar(s.netSales)}</td>
              <td className="num">{sar(s.royalty)}</td>
              <td />
              <td className="num">{sar(s.marketing)}</td>
            </tr>
          </tbody>
        </table>
        {s.threshold != null && <p className="muted small">حد الدعاية والإعلان: {sar(s.threshold)} صافي مبيعات للفرع خلال الفترة؛ عند بلوغه تُحتسب النسبة على كامل مبيعاته.</p>}

        <h2>ملخص المستحق</h2>
        <table style={{ maxWidth: 420 }}>
          <tbody>
            <tr><th>الإتاوة</th><td className="num">{sar(s.royalty)}</td></tr>
            <tr><th>الدعاية والإعلان</th><td className="num">{sar(s.marketing)}</td></tr>
            <tr><th>الإجمالي قبل الضريبة</th><td className="num">{sar(s.subtotal)}</td></tr>
            <tr><th>ضريبة القيمة المضافة {pct(feeVatBp)}</th><td className="num">{sar(s.vat)}</td></tr>
            <tr className="tot"><th>المستحق شامل الضريبة</th><td className="num">{sar(s.total)}</td></tr>
          </tbody>
        </table>
        {row.issued?.sapInvoiceNo && <p>فاتورة SAP: <strong dir="ltr">{row.issued.sapInvoiceNo}</strong></p>}
        <p className="muted small">هذا الكشف أساس فاتورة المستحقات التي تصدر من SAP، والمبالغ بالريال السعودي.</p>
      </div>
      <History franchiseeId={row.franchisee.id} />
    </Modal>
  );
}

function History({ franchiseeId }: { franchiseeId: string }) {
  const [list, setList] = useState<{ id: string; number: string; period: string; total: number; sapInvoiceNo: string | null; issuedAt: string; voidedAt: string | null; voidReason: string | null }[] | null>(null);
  useEffect(() => { api<typeof list>(`/admin/franchise-fees/history/${franchiseeId}`).then(setList).catch(() => setList([])); }, [franchiseeId]);
  if (!list?.length) return null;
  return (
    <>
      <h3>الكشوف السابقة</h3>
      <table>
        <thead><tr><th>الرقم</th><th>الفترة</th><th>المستحق</th><th>SAP</th><th>الإصدار</th><th>الحالة</th></tr></thead>
        <tbody>
          {list.map((h) => (
            <tr key={h.id} className={h.voidedAt ? 'dim' : ''}>
              <td className="mono">{h.number}</td><td>{h.period}</td><td>{sar(h.total)}</td><td className="mono">{h.sapInvoiceNo ?? '—'}</td>
              <td className="small">{dt(h.issuedAt)}</td>
              <td className="small">{h.voidedAt ? `ملغى: ${h.voidReason ?? ''}` : 'ساري'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
