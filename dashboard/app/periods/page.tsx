'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, Branch, del, post, sar } from '../../lib/api';

interface DeviceStatus {
  id: string; name: string; branch: { id: string; name: string };
  lastSyncAt: string | null; pendingCount: number; oldestPendingAt: string | null;
  silentMinutes: number | null; state: 'OK' | 'PENDING' | 'SILENT';
}
interface Snapshot {
  orders: number; total: number; subtotal: number; vat: number; discount: number;
  voidedOrders: number; voidedTotal: number; refundOrders?: number; refundTotal?: number; byMethod: Record<string, number>; byTender?: Record<string, number>;
}
interface Check {
  ready: boolean; alreadyClosed?: boolean; reason?: string;
  blockers: { device: string; reason: string }[]; warnings: { device: string; reason: string }[];
  devices?: { device: string; status: 'OK' | 'PENDING' | 'SILENT' | 'NEVER' | 'NOT_IN_PERIOD' | 'UNLINKED'; detail: string }[];
  checkedDevices?: number;
  snapshot: Snapshot;
}
const EVIDENCE: Record<string, [string, string]> = {
  OK: ['b-ok', '✓ مكتمل'], PENDING: ['b-err', '✘ طلبات معلّقة'], SILENT: ['b-warn', '⚠ لم يتصل بعد نهاية الشهر'],
  NEVER: ['b-warn', '⚠ لم يتصل أبدًا'], UNLINKED: ['b-warn', '⚠ مفصول'], NOT_IN_PERIOD: ['b-wait', 'خارج الفترة'],
};
interface Close {
  id: string; branchId: string; branch: string; month: string; closedAt: string; forced: boolean;
  snapshot: Snapshot; lateOrders: number; lateTotal: number; notes: string | null;
}
interface Late {
  orders: { id: string; orderNumber: number; status: string; total: number; createdAt: string; syncedAt: string; device: { name: string } }[];
}

const METHODS: Record<string, string> = { CASH: 'نقدًا', CARD: 'بطاقة', ONLINE: 'عبر التطبيقات', OTHER: 'أخرى' };
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const lastMonth = () => {
  const d = new Date(Date.now() + 3 * 3600_000);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

export default function PeriodsPage() {
  const [devices, setDevices] = useState<DeviceStatus[]>([]);
  const [closes, setCloses] = useState<Close[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchId, setBranchId] = useState('');
  const [month, setMonth] = useState(lastMonth());
  const [check, setCheck] = useState<Check | null>(null);
  const [late, setLate] = useState<{ close: Close; data: Late } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [d, c, b] = await Promise.all([
        api<DeviceStatus[]>('/admin/sync-status'),
        api<Close[]>('/admin/periods'),
        api<Branch[]>('/admin/branches'),
      ]);
      setDevices(d); setCloses(c); setBranches(b);
      setBranchId((x) => x || b[0]?.id || '');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000); // تحديث حالة الأجهزة كل 30 ثانية
    return () => clearInterval(t);
  }, [load]);

  async function runCheck() {
    setError(null);
    try {
      setCheck(await api<Check>(`/admin/periods/check?branchId=${branchId}&month=${month}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function doClose(force: boolean) {
    setBusy(true);
    setError(null);
    try {
      await post('/admin/periods/close', { branchId, month, force });
      setCheck(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const problems = devices.filter((d) => d.state !== 'OK');

  return (
    <Shell title="إقفال الأشهر ومزامنة الفروع">
      <ErrorBox error={check || late ? null : error} />

      <div className="card">
        <div className="card-head">
          <h2>حالة مزامنة أجهزة الكاشير</h2>
          {problems.length === 0
            ? <span className="badge b-ok">كل الأجهزة متزامنة</span>
            : <span className="badge b-warn">{problems.length} جهاز يحتاج متابعة</span>}
        </div>
        <table>
          <thead><tr><th>الجهاز</th><th>الفرع</th><th>آخر مزامنة</th><th>طلبات لم تُرسل</th><th>أقدم طلب معلّق</th><th>الحالة</th></tr></thead>
          <tbody>
            {devices.map((d) => (
              <tr key={d.id}>
                <td><strong>{d.name}</strong></td>
                <td className="small">{d.branch.name}</td>
                <td className="small">{fmt(d.lastSyncAt)}{d.silentMinutes != null && d.silentMinutes > 1 && <div className="muted">قبل {d.silentMinutes} دقيقة</div>}</td>
                <td className={d.pendingCount ? 'neg' : ''}>{d.pendingCount}</td>
                <td className="small">{fmt(d.oldestPendingAt)}</td>
                <td>
                  {d.state === 'OK' && <span className="badge b-ok">متزامن</span>}
                  {d.state === 'PENDING' && <span className="badge b-err">لديه مبيعات لم تُرسل</span>}
                  {d.state === 'SILENT' && <span className="badge b-warn">غير متصل منذ مدة</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">
          كل جهاز يُبلغ عند كل مزامنة كم طلبًا لم يُرسل بعد. التقارير تُحسب بوقت البيع الفعلي على الجهاز،
          فلا ينتقل بيع من شهر لآخر بسبب تأخر المزامنة.
        </p>
      </div>

      <div className="card mt">
        <h2>إقفال شهر</h2>
        <p className="muted small">
          الإقفال يتأكد أن كل أجهزة الفرع أرسلت مبيعاتها حتى نهاية الشهر، ثم يجمّد أرقامه. أي طلب يصل بعد الإقفال
          بتاريخ داخل الشهر لا يغيّر الأرقام المقفلة بصمت، بل يظهر هنا كـ"تسوية متأخرة" لمراجعتها.
        </p>
        <div className="toolbar">
          <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
          <button className="btn primary" disabled={!branchId} onClick={runCheck}>فحص الجاهزية</button>
        </div>
      </div>

      <div className="card mt">
        <h2>الأشهر المقفلة</h2>
        <table>
          <thead><tr><th>الشهر</th><th>الفرع</th><th>الطلبات</th><th>المبيعات المقفلة</th><th>الضريبة</th><th>تسويات متأخرة</th><th>أُقفل في</th><th></th></tr></thead>
          <tbody>
            {closes.map((c) => (
              <tr key={c.id}>
                <td><strong dir="ltr">{c.month}</strong>{c.forced && <span className="badge b-warn">إقفال إجباري</span>}</td>
                <td className="small">{c.branch}</td>
                <td>{c.snapshot.orders}</td>
                <td>{sar(c.snapshot.total)}</td>
                <td>{sar(c.snapshot.vat)}</td>
                <td>
                  {c.lateOrders
                    ? <button className="btn small" onClick={async () => setLate({ close: c, data: await api<Late>(`/admin/periods/${c.id}/late`) })}>
                        <span className="neg">{c.lateOrders} طلب · {sar(c.lateTotal)}</span>
                      </button>
                    : <span className="muted small">لا يوجد</span>}
                </td>
                <td className="small">{fmt(c.closedAt)}</td>
                <td>
                  <button className="btn ghost small" onClick={() => confirm(`إعادة فتح ${c.month} لـ ${c.branch}؟`) && del(`/admin/periods/${c.id}`).then(load)}>
                    إعادة فتح
                  </button>
                </td>
              </tr>
            ))}
            {!closes.length && <tr><td colSpan={8} className="muted">لم يُقفل أي شهر بعد</td></tr>}
          </tbody>
        </table>
      </div>

      {check && (
        <Modal size="wide" exportName={`فحص إقفال ${month}`} title={`إقفال ${month} — ${branches.find((b) => b.id === branchId)?.name ?? ''}`} onClose={() => setCheck(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setCheck(null)}>إلغاء</button>
            {!check.alreadyClosed && !check.reason && (check.ready
              ? <button className="btn primary" disabled={busy} onClick={() => doClose(false)}>إقفال الشهر</button>
              : <button className="btn danger" disabled={busy}
                  onClick={() => confirm('إقفال رغم وجود أجهزة غير مكتملة المزامنة؟ أي مبيعات تصل لاحقًا ستظهر كتسويات متأخرة.') && doClose(true)}>
                  إقفال رغم التحذيرات
                </button>)}
          </>}>
          {check.alreadyClosed && <div className="warn-box">هذا الشهر مقفل مسبقًا لهذا الفرع.</div>}
          {check.reason && <div className="warn-box">{check.reason}</div>}
          {check.ready && (
            <div className="ok-box">
              تم التحقق من {check.checkedDevices ?? 0} جهاز كان يعمل خلال الشهر: جميعها اتصلت بالخادم بعد نهاية الشهر ولا توجد لديها طلبات معلّقة — الأرقام نهائية.
            </div>
          )}
          {check.blockers.length > 0 && (
            <>
              <h3>أجهزة لديها مبيعات من هذا الشهر لم تُرسل</h3>
              <ul className="steps-log">{check.blockers.map((b, i) => <li key={i} className="bad"><span>✘</span> {b.device}<div className="small">{b.reason}</div></li>)}</ul>
              <p className="muted small">شغّل هذه الأجهزة واتصل بالإنترنت ثم أعد الفحص.</p>
            </>
          )}
          {check.warnings.length > 0 && (
            <>
              <h3>لا يمكن تأكيد اكتمال المبيعات</h3>
              <ul className="steps-log">{check.warnings.map((b, i) => <li key={i}><span>⚠</span> {b.device}<div className="small muted">{b.reason}</div></li>)}</ul>
            </>
          )}
          {!!check.devices?.length && (
            <>
              <h3>الدليل: حالة كل جهاز</h3>
              <table>
                <thead><tr><th>الجهاز</th><th>الحالة</th><th>التفاصيل</th></tr></thead>
                <tbody>
                  {check.devices.map((d) => (
                    <tr key={d.device}><td>{d.device}</td><td><span className={`badge ${EVIDENCE[d.status][0]}`}>{EVIDENCE[d.status][1]}</span></td><td className="small muted">{d.detail}</td></tr>
                  ))}
                </tbody>
              </table>
              <p className="faint small">يُعتبر الجهاز مكتملًا فقط إذا اتصل بالخادم بعد نهاية الشهر وأكّد أنه لا يحمل طلبات غير مرسلة.</p>
            </>
          )}
          <h3>أرقام الشهر حاليًا</h3>
          <div className="totals-box">
            <div><span>عدد الطلبات</span><span>{check.snapshot.orders}</span></div>
            <div><span>صافي المبيعات قبل الضريبة</span><span>{sar(check.snapshot.subtotal)}</span></div>
            <div><span>ضريبة القيمة المضافة</span><span>{sar(check.snapshot.vat)}</span></div>
            <div><span>الخصومات</span><span>{sar(check.snapshot.discount)}</span></div>
            {check.snapshot.byTender
              ? Object.entries(check.snapshot.byTender).map(([k, v]) => <div key={k}><span dir="ltr">{k}</span><span>{sar(v)}</span></div>)
              : Object.entries(check.snapshot.byMethod).map(([k, v]) => <div key={k}><span>{METHODS[k] ?? k}</span><span>{sar(v)}</span></div>)}
            <div><span>الملغاة</span><span>{check.snapshot.voidedOrders} · {sar(check.snapshot.voidedTotal)}</span></div>
            {!!check.snapshot.refundOrders && <div><span>المرتجعات (مطروحة)</span><span>{check.snapshot.refundOrders} · {sar(check.snapshot.refundTotal ?? 0)}</span></div>}
            <div className="grand"><span>إجمالي المبيعات</span><span>{sar(check.snapshot.total)}</span></div>
          </div>
        </Modal>
      )}

      {late && (
        <Modal size="wide" exportName={`تسويات متأخرة ${late.close.month}`} title={`تسويات متأخرة — ${late.close.month} — ${late.close.branch}`} onClose={() => setLate(null)}
          footer={<button className="btn" onClick={() => setLate(null)}>إغلاق</button>}>
          <p className="muted small">طلبات بتاريخ داخل الشهر المقفل وصلت أو تغيّرت بعد الإقفال. الأرقام المقفلة لم تتغير، وهذه تُعالج كتسوية.</p>
          <table>
            <thead><tr><th>الطلب</th><th>الجهاز</th><th>وقت البيع</th><th>وقت الوصول</th><th>الحالة</th><th>المبلغ</th></tr></thead>
            <tbody>
              {late.data.orders.map((o) => (
                <tr key={o.id}>
                  <td>#{o.orderNumber}</td><td className="small">{o.device.name}</td>
                  <td className="small">{fmt(o.createdAt)}</td><td className="small">{fmt(o.syncedAt)}</td>
                  <td className="small">{o.status === 'VOIDED' ? 'ملغى' : 'مدفوع'}</td><td>{sar(o.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      )}
    </Shell>
  );
}
