'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../../components/Shell';
import { useFrame } from '../../../components/AppFrame';
import { api, canAny, imageSrc, post, sar } from '../../../lib/api';
import { packLabel } from '../../../lib/supply';

interface PettyLine { id: string; name: string; quantity: string; total: number; baseUnit: string; purchaseUnit: string | null; purchaseFactor: string }
interface Petty {
  id: string; number: string; branchName: string | null; vendorName: string | null; total: number;
  status: 'APPROVED' | 'PENDING' | 'REJECTED'; pendingReason: string | null; problem: string | null; receiptUrl: string | null;
  createdAt: string; createdByName: string | null; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null;
  postedAt: string | null; lines: PettyLine[];
}

const STATUS: Record<string, { label: string; cls: string }> = {
  APPROVED: { label: 'دخلت المخزون', cls: 'b-ok' },
  PENDING: { label: 'بانتظار المراجعة', cls: 'b-warn' },
  REJECTED: { label: 'مرفوضة', cls: 'b-err' },
};
const WHY: Record<string, string> = {
  OVER_LIMIT: 'فوق حد الاعتماد التلقائي',
  NO_RECEIPT: 'بانتظار صورة الإيصال',
  INVALID: 'بيانات لا تُقبل كما هي',
};
/** سعر الوحدة بوحدة الشراء (كجم…) إن وُجدت، وإلا بالوحدة الأساسية */
const unitPrice = (l: PettyLine) => {
  const f = l.purchaseUnit && Number(l.purchaseFactor) > 1 ? Number(l.purchaseFactor) : 1;
  const per = (l.total / (Number(l.quantity) / f)) / 100;
  return `${per.toLocaleString('en-US', { maximumFractionDigits: 2 })} ر.س / ${f > 1 ? l.purchaseUnit : l.baseUnit}`;
};
const fmt = (d: string) => new Date(d).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' });

/** المشتريات النقدية من الفروع (بقالة من الدرج): مراجعة المحاسب للمعلّق، والإيصالات، والسجل */
export default function PettyPage() {
  const { session } = useFrame();
  const canDecide = canAny(session, ['inventory.purchases', 'supply.approve']);
  const [status, setStatus] = useState('PENDING');
  const [rows, setRows] = useState<Petty[]>([]);
  const [open, setOpen] = useState<Petty | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<Petty[]>(`/admin/supply/petty${status ? `?status=${status}` : ''}`);
      setRows(r);
      setOpen((o) => (o ? r.find((x) => x.id === o.id) ?? null : null));
    } catch (e) { setError((e as Error).message); }
  }, [status]);
  useEffect(() => { load(); }, [load]);

  return (
    <Shell title="المشتريات النقدية من الفروع">
      <p className="muted small">
        ما اشتراه موظفو الفروع من الدرج (نعناع، حليب…) وسجّلوه في الكاشير. المعتمد دخل المخزون بسعره. المرفوض لا يدخل المخزون ويبقى مصروفًا نثريًا من الوردية.
        حد الاعتماد التلقائي وشرط الإيصال في «إعدادات التوريد».
      </p>
      <div className="tabs">
        {[['PENDING', 'بانتظار المراجعة'], ['APPROVED', 'دخلت المخزون'], ['REJECTED', 'مرفوضة'], ['', 'الكل']].map(([k, l]) => (
          <button key={k} className={`tab ${status === k ? 'on' : ''}`} onClick={() => setStatus(k)}>{l}</button>
        ))}
      </div>
      <ErrorBox error={open ? null : error} />
      <div className="card">
        <table>
          <thead><tr><th>الرقم</th><th>الفرع</th><th>البائع</th><th>الأصناف</th><th>المبلغ</th><th>الحالة</th><th>الوقت</th></tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} className="clickable" onClick={() => { setError(null); setOpen(p); }}>
                <td dir="ltr"><code>{p.number}</code></td>
                <td>{p.branchName}</td>
                <td>{p.vendorName ?? '—'}</td>
                <td className="small">{p.lines.map((l) => l.name).join('، ')}</td>
                <td>{sar(p.total)}</td>
                <td>
                  <span className={`badge ${STATUS[p.status].cls}`}>{STATUS[p.status].label}</span>
                  {p.status === 'PENDING' && p.pendingReason && <div className="muted small">{WHY[p.pendingReason]}</div>}
                </td>
                <td className="small">{fmt(p.createdAt)}{p.receiptUrl && <div className="muted">بإيصال</div>}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={7} className="muted">لا مشتريات هنا</td></tr>}
          </tbody>
        </table>
      </div>
      {open && <PettyView p={open} canDecide={canDecide} onClose={() => setOpen(null)} onChanged={load} />}
    </Shell>
  );
}

function PettyView({ p, canDecide, onClose, onChanged }: { p: Petty; canDecide: boolean; onClose: () => void; onChanged: () => Promise<void> }) {
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sum = p.lines.reduce((s, l) => s + l.total, 0);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null);
    try { await fn(); await onChanged(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const upload = (file: File) => run(() => {
    const fd = new FormData();
    fd.append('file', file);
    return api(`/admin/supply/petty/${p.id}/receipt`, { method: 'POST', body: fd });
  });

  return (
    <Modal size="wide" title={`مشتريات نقدية ${p.number}`} onClose={onClose}
      footer={<>
        <ErrorBox error={error} />
        {p.status === 'PENDING' && canDecide && (
          <>
            <input aria-label="ملاحظة القرار" placeholder="سبب الرفض / ملاحظة" value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="btn" disabled={busy || note.trim().length < 2} onClick={() => run(() => post(`/admin/supply/petty/${p.id}/decide`, { approve: false, note }))}>رفض</button>
            <button className="btn primary" disabled={busy || sum !== p.total} onClick={() => run(() => post(`/admin/supply/petty/${p.id}/decide`, { approve: true, note: note || undefined }))}>اعتماد وإدخال المخزون</button>
          </>
        )}
      </>}>
      <div className="row-between">
        <div>
          <strong>{p.branchName}</strong>{p.vendorName && <span className="muted"> · {p.vendorName}</span>}
          <div className="muted small">{fmt(p.createdAt)} · {p.createdByName}</div>
        </div>
        <span className={`badge ${STATUS[p.status].cls}`}>{STATUS[p.status].label}</span>
      </div>
      {p.status === 'PENDING' && p.pendingReason && <p className="small">سبب الانتظار: {WHY[p.pendingReason]}</p>}
      {p.problem && <div className="error-box">{p.problem}</div>}
      {p.decisionNote && <p className="small">ملاحظة القرار: {p.decisionNote}{p.decidedByName ? ` — ${p.decidedByName}` : ''}</p>}

      <table>
        <thead><tr><th>الصنف</th><th>الكمية</th><th>المبلغ</th><th>سعر الوحدة</th></tr></thead>
        <tbody>
          {p.lines.map((l) => (
            <tr key={l.id}>
              <td>{l.name}</td>
              <td className="small">{packLabel(l.quantity, l.baseUnit, l.purchaseUnit, l.purchaseFactor)}</td>
              <td>{sar(l.total)}</td>
              <td className="small muted">{unitPrice(l)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small">المصروف من الدرج: <strong>{sar(p.total)}</strong>{sum !== p.total && <span className="neg"> — الأصناف {sar(sum)} لا تساويه، فلا تُعتمد؛ ارفضها لتبقى مصروفًا نثريًا</span>}</p>

      <h3>الإيصال</h3>
      {p.receiptUrl ? (
        <a href={imageSrc(p.receiptUrl)!} target="_blank" rel="noreferrer">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={imageSrc(p.receiptUrl)!} alt={`إيصال ${p.number}`} style={{ maxWidth: 320, maxHeight: 420, borderRadius: 8, border: '1px solid var(--line)' }} />
        </a>
      ) : <p className="muted small">لم تُرفق صورة بعد.</p>}
      <label className="small">إرفاق صورة{p.receiptUrl ? ' بدلًا منها' : ''}
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); }} />
      </label>
    </Modal>
  );
}
