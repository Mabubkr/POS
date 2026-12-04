'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { BranchPicker } from '../../components/SearchSelect';
import { FilterTiles, ListToolbar, Pager, Tile, Tone, matches, usePaged } from '../../components/BigList';
import { api, Branch, del, post, sar } from '../../lib/api';

interface BranchMeta {
  id: string; name: string; code: string | null; ownership: string; regionId: string | null;
  region: { name: string } | null; franchisee: { name: string } | null;
}
interface DeviceStatus {
  id: string; name: string; branch: BranchMeta;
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
  id: string; branchId: string; branch: string; branchCode: string | null; month: string; closedAt: string; forced: boolean;
  snapshot: Snapshot; lateOrders: number; lateTotal: number; notes: string | null;
}
interface Late {
  orders: { id: string; orderNumber: number; status: string; total: number; createdAt: string; syncedAt: string; device: { name: string } }[];
}
type CloseStatus = 'READY' | 'WARN' | 'BLOCKED' | 'CLOSED' | 'NOT_ENDED';
interface CheckAllRow {
  branch: { id: string; name: string; code: string | null; ownership: string; region: string | null; franchisee: string | null; isActive: boolean };
  status: CloseStatus; closedAt: string | null; forced: boolean; issues: string[]; devices: number; orders: number; total: number;
}
const CLOSE_STATUS: Record<CloseStatus, [string, string]> = {
  READY: ['b-ok', 'جاهز للإقفال'], WARN: ['b-warn', 'لا يمكن التأكيد'], BLOCKED: ['b-err', 'مبيعات لم تُرسل'],
  CLOSED: ['b-info', 'مقفل'], NOT_ENDED: ['b-wait', 'الشهر لم ينتهِ'],
};
const CLOSE_RANK: Record<CloseStatus, number> = { BLOCKED: 0, WARN: 1, READY: 2, NOT_ENDED: 3, CLOSED: 4 };

const METHODS: Record<string, string> = { CASH: 'نقدًا', CARD: 'بطاقة', ONLINE: 'عبر التطبيقات', OTHER: 'أخرى' };
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const lastMonth = () => {
  const d = new Date(Date.now() + 3 * 3600_000);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};
/** «منذ…» مقروءة للدقائق */
function ago(min: number | null) {
  if (min == null) return 'لم يتصل أبدًا';
  if (min < 2) return 'الآن';
  if (min < 60) return `منذ ${min} دقيقة`;
  const h = Math.round(min / 60);
  if (h < 48) return `منذ ${h} ساعة`;
  return `منذ ${Math.round(h / 24)} يومًا`;
}
type GroupMode = 'none' | 'region' | 'franchisee';
const GROUPS: [GroupMode, string][] = [['none', 'بدون'], ['region', 'المنطقة'], ['franchisee', 'الملكية / شركة الامتياز']];
const groupOf = (mode: GroupMode, b: { ownership: string; region?: string | null; franchisee?: string | null }) =>
  mode === 'region' ? b.region ?? 'بدون منطقة' : mode === 'franchisee' ? (b.ownership === 'FRANCHISE' ? `امتياز: ${b.franchisee ?? '—'}` : 'الفروع المملوكة') : '';

export default function PeriodsPage() {
  const [devices, setDevices] = useState<DeviceStatus[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchId, setBranchId] = useState('');
  const [month, setMonth] = useState(lastMonth());
  const [check, setCheck] = useState<Check | null>(null);
  const [late, setLate] = useState<{ close: Close; data: Late } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [closedTick, setClosedTick] = useState(0);

  const load = useCallback(async () => {
    try {
      const [d, b] = await Promise.all([api<DeviceStatus[]>('/admin/sync-status'), api<Branch[]>('/admin/branches')]);
      setDevices(d); setBranches(b);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000); // تحديث حالة الأجهزة كل 30 ثانية
    return () => clearInterval(t);
  }, [load]);

  async function openCheck(id: string, m = month) {
    setError(null);
    setBranchId(id);
    setMonth(m);
    try {
      setCheck(await api<Check>(`/admin/periods/check?branchId=${id}&month=${m}`));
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
      setClosedTick((x) => x + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const stores = useMemo(() => branches.filter((b) => !b.locationType || b.locationType === 'STORE'), [branches]);

  return (
    <Shell title="إقفال الأشهر ومزامنة الفروع">
      <ErrorBox error={check || late ? null : error} />
      <SyncStatusCard devices={devices} />
      <SyncChecksCard />
      <MonthCloseCard branches={stores} month={month} setMonth={setMonth} onOpen={openCheck} tick={closedTick} onClosed={() => setClosedTick((x) => x + 1)} />
      <ClosedMonthsCard tick={closedTick} branches={stores} onLate={async (c) => setLate({ close: c, data: await api<Late>(`/admin/periods/${c.id}/late`) })}
        onReopen={async (c) => { if (confirm(`إعادة فتح ${c.month} لـ ${c.branch}؟`)) { await del(`/admin/periods/${c.id}`); setClosedTick((x) => x + 1); } }} />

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

// ───────────────────── طلبات التحقق من وصول المبيعات حتى تاريخ ─────────────────────

interface SyncCheckRow { id: string; untilDate: string; note: string | null; status: 'OPEN' | 'DONE' | 'CLOSED'; createdAt: string; lastRunAt: string | null; total: number; complete: number }
interface SyncCheckBranchRow {
  branchId: string; branchName: string; branchCode: string | null; status: string; detail: string;
  devices: { name: string; status: string; detail: string }[]; orders: number; net: number; checkedAt: string; completedAt: string | null;
}
interface SyncCheckDetail { id: string; untilDate: string; note: string | null; status: 'OPEN' | 'DONE' | 'CLOSED'; createdAt: string; lastRunAt: string | null; branches: SyncCheckBranchRow[]; newlyComplete?: string[] }
const SC_STATUS: Record<string, [string, string]> = {
  COMPLETE: ['b-ok', '✓ وصلت مبيعاته'], PENDING: ['b-err', '✘ طلبات لم تُرسل'], SILENT: ['b-warn', '⚠ جهاز لم يتصل بعد'],
  NO_DEVICE: ['b-wait', 'لا جهاز كاشير'], NOT_ENDED: ['b-info', 'اليوم لم ينتهِ'],
};
const yesterdayYmd = () => new Date(Date.now() + 3 * 3600_000 - 86400_000 - 4 * 3600_000).toISOString().slice(0, 10);

/**
 * «هل وصلت مبيعات كل الفروع حتى يوم كذا؟» — نتيجة كل فرع تُحفظ مع الطلب.
 * إعادة الفحص تتابع غير المكتمل فقط، وتذكر ما اكتمل الآن؛ ولبدء فحص كامل من جديد يُنشأ طلب جديد.
 */
function SyncChecksCard() {
  const [rows, setRows] = useState<SyncCheckRow[]>([]);
  const [until, setUntil] = useState(yesterdayYmd());
  const [note, setNote] = useState('');
  const [open, setOpen] = useState<SyncCheckDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** إنهاء طلب مفتوح: سببه يُكتب قبل التأكيد */
  const [closing, setClosing] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setRows(await api<SyncCheckRow[]>('/admin/sync-checks')); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function act(fn: () => Promise<SyncCheckDetail>) {
    setBusy(true); setError(null);
    try { setOpen(await fn()); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const counts: Record<string, number> = {};
  for (const b of open?.branches ?? []) counts[b.status] = (counts[b.status] ?? 0) + 1;
  const [scF, setScF] = useState<string | null>(null);
  const [scQ, setScQ] = useState('');
  // الافتراضي: غير المكتمل إن وُجد
  const scFilter = scF ?? (open && open.branches.some((b) => b.status !== 'COMPLETE') ? '!COMPLETE' : '');
  const scRows = useMemo(() => (open?.branches ?? [])
    .filter((b) => !scFilter || (scFilter === '!COMPLETE' ? b.status !== 'COMPLETE' : b.status === scFilter))
    .filter((b) => matches(scQ, b.branchName, b.branchCode, b.detail)), [open, scFilter, scQ]);
  const scP = usePaged(scRows, 50, `${open?.id}|${scFilter}|${scQ}`);
  useEffect(() => { setScF(null); setScQ(''); }, [open?.id]);

  return (
    <div className="card mt">
      <h2>التحقق من وصول المبيعات حتى تاريخ</h2>
      <p className="muted small">
        يفحص كل فرع: هل اتصلت كل أجهزة الكاشير بعد نهاية يوم العمل المختار بلا طلبات معلّقة من قبله؟ نتيجة كل فرع تُحفظ مع الطلب،
        و«إعادة الفحص» تتابع الفروع غير المكتملة فقط وتُظهر ما اكتمل منذ آخر فحص.
      </p>
      <div className="row-inline">
        <label className="inline">حتى نهاية يوم <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
        <input placeholder="ملاحظة (اختياري) مثل: إقفال نوفمبر" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        <button className="btn primary" disabled={busy || !until} onClick={() => act(() => post<SyncCheckDetail>('/admin/sync-checks', { untilDate: until, note: note || undefined }))}>طلب جديد</button>
      </div>
      {!open && <ErrorBox error={error} />}
      <table className="mt">
        <thead><tr><th>حتى يوم</th><th>ملاحظة</th><th>الفروع المكتملة</th><th>آخر فحص</th><th>الحالة</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="clickable" onClick={() => act(() => api<SyncCheckDetail>(`/admin/sync-checks/${r.id}`))}>
              <td>{r.untilDate}</td>
              <td className="small">{r.note ?? <span className="muted">—</span>}</td>
              <td>{r.complete} / {r.total}</td>
              <td className="small">{fmt(r.lastRunAt)}</td>
              <td>{r.status === 'DONE' ? <span className="badge b-ok">اكتمل</span> : r.status === 'CLOSED' ? <span className="badge b-wait">مُنهى</span> : <span className="badge b-warn">مفتوح</span>}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={5} className="muted">لا طلبات بعد</td></tr>}
        </tbody>
      </table>

      {open && (
        <Modal size="wide" title={`وصول المبيعات حتى ${open.untilDate}`} onClose={() => { setOpen(null); setClosing(null); }}
          footer={<>
            <ErrorBox error={error} />
            {closing !== null ? (
              <>
                <input placeholder="سبب الإنهاء، مثل: فرع مغلق أو طلب مكرر" value={closing} maxLength={200} autoFocus
                  onChange={(e) => setClosing(e.target.value)} aria-label="سبب إنهاء الطلب" />
                <button className="btn" onClick={() => setClosing(null)}>تراجع</button>
                <button className="btn danger" disabled={busy || closing.trim().length < 3}
                  onClick={() => act(() => post<SyncCheckDetail>(`/admin/sync-checks/${open.id}/close`, { reason: closing.trim() })).then(() => setClosing(null))}>تأكيد الإنهاء</button>
              </>
            ) : <>
            <button className="btn" onClick={() => setOpen(null)}>إغلاق</button>
            {open.status === 'OPEN' && <button className="btn ghost" onClick={() => setClosing('')}>إنهاء الطلب</button>}
            {open.status === 'OPEN' && (
              <button className="btn primary" disabled={busy} onClick={() => act(() => post<SyncCheckDetail>(`/admin/sync-checks/${open.id}/recheck`, {}))}>إعادة فحص غير المكتمل</button>
            )}
            </>}
          </>}>
          {open.note && <p className="small">{open.note}</p>}
          <FilterTiles value={scFilter} onChange={setScF} tiles={[
            { key: '!COMPLETE', label: 'غير المكتمل', count: open.branches.length - (counts.COMPLETE ?? 0), tone: open.branches.length - (counts.COMPLETE ?? 0) ? 'err' : 'ok' },
            ...Object.entries(counts).map(([k, c]) => ({ key: k, label: SC_STATUS[k]?.[1] ?? k, count: c, tone: (k === 'COMPLETE' ? 'ok' : k === 'PENDING' ? 'err' : k === 'SILENT' ? 'warn' : 'muted') as Tone })),
            { key: '', label: 'كل الفروع', count: open.branches.length, tone: 'info' },
          ]} />
          {open.newlyComplete && (
            <div className={open.newlyComplete.length ? 'ok-box' : 'muted small'}>
              {open.newlyComplete.length
                ? `اكتمل الآن (${open.newlyComplete.length}): ${open.newlyComplete.slice(0, 20).join('، ')}${open.newlyComplete.length > 20 ? ` و${open.newlyComplete.length - 20} أخرى` : ''}`
                : 'لم يكتمل فرع جديد منذ آخر فحص.'}
            </div>
          )}
          <ListToolbar q={scQ} onQ={setScQ} />
          <div className="table-scroll">
            <table className="no-sort">
              <thead><tr><th>الفرع</th><th>الحالة</th><th>التفاصيل</th><th>طلبات اليوم</th><th>صافي اليوم</th><th>اكتمل</th></tr></thead>
              <tbody>
                {scP.slice.map((b) => (
                  <tr key={b.branchId}>
                    <td><strong>{b.branchName}</strong>{b.branchCode && <div className="muted small" dir="ltr">{b.branchCode}</div>}</td>
                    <td><span className={`badge ${SC_STATUS[b.status]?.[0] ?? ''}`}>{SC_STATUS[b.status]?.[1] ?? b.status}</span></td>
                    <td className="small">{b.detail}</td>
                    <td>{b.orders}</td>
                    <td>{sar(b.net)}</td>
                    <td className="small">{fmt(b.completedAt)}</td>
                  </tr>
                ))}
                {!scRows.length && <tr><td colSpan={6} className="muted">{scFilter === '!COMPLETE' ? '✓ كل الفروع مكتملة' : 'لا نتائج'}</td></tr>}
              </tbody>
            </table>
          </div>
          <Pager p={scP} />
          <p className="muted small">«طلبات اليوم» و«صافي اليوم» لمبيعات يوم {open.untilDate} كما وصلت حتى آخر فحص للفرع.</p>
        </Modal>
      )}
    </div>
  );
}

// ───────────────────── حالة مزامنة الأجهزة (مصمّمة لمئات الفروع) ─────────────────────

const SYNC_RANK = { PENDING: 0, SILENT: 1, OK: 2 } as const;

/**
 * تبدأ بالاستثناءات: مربعات العدّ تفلتر، والافتراضي «يحتاج متابعة» إن وُجد.
 * الترتيب بالأخطر أولًا: مبيعات لم تُرسل، ثم الأطول انقطاعًا.
 */
function SyncStatusCard({ devices }: { devices: DeviceStatus[] }) {
  const [f, setF] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [g, setG] = useState<GroupMode>('none');
  const n = { PENDING: 0, SILENT: 0, OK: 0 };
  for (const d of devices) n[d.state]++;
  const attn = n.PENDING + n.SILENT;
  const filt = f ?? (attn ? 'ATTN' : '');
  const tiles: Tile[] = [
    { key: 'ATTN', label: 'يحتاج متابعة', count: attn, tone: attn ? 'err' : 'ok' },
    { key: 'PENDING', label: 'عليه مبيعات لم تُرسل', count: n.PENDING, tone: n.PENDING ? 'err' : 'muted' },
    { key: 'SILENT', label: 'غير متصل أكثر من ساعة', count: n.SILENT, tone: n.SILENT ? 'warn' : 'muted' },
    { key: 'OK', label: 'متزامن', count: n.OK, tone: 'ok' },
    { key: '', label: 'كل الأجهزة', count: devices.length, tone: 'info' },
  ];
  const rows = useMemo(() => devices
    .filter((d) => !filt || (filt === 'ATTN' ? d.state !== 'OK' : d.state === filt))
    .filter((d) => matches(q, d.name, d.branch.name, d.branch.code, d.branch.region?.name, d.branch.franchisee?.name))
    .map((d) => ({ d, grp: groupOf(g, { ownership: d.branch.ownership, region: d.branch.region?.name, franchisee: d.branch.franchisee?.name }) }))
    .sort((a, b) => a.grp.localeCompare(b.grp, 'ar') || SYNC_RANK[a.d.state] - SYNC_RANK[b.d.state]
      || b.d.pendingCount - a.d.pendingCount || (b.d.silentMinutes ?? 1e9) - (a.d.silentMinutes ?? 1e9) || a.d.branch.name.localeCompare(b.d.branch.name, 'ar')),
  [devices, filt, q, g]);
  const p = usePaged(rows, 50, `${filt}|${q}|${g}`);
  const branchCount = new Set(rows.map((r) => r.d.branch.id)).size;

  return (
    <div className="card">
      <div className="card-head">
        <h2>حالة مزامنة أجهزة الكاشير</h2>
        <span className="muted small">{devices.length} جهاز في {new Set(devices.map((d) => d.branch.id)).size} فرع · تتحدث كل 30 ثانية</span>
      </div>
      <FilterTiles tiles={tiles} value={filt} onChange={setF} />
      <ListToolbar q={q} onQ={setQ} groupBy={g} onGroupBy={(x) => setG(x as GroupMode)} groupOptions={GROUPS}>
        <span className="muted small">{rows.length} جهاز في {branchCount} فرع</span>
      </ListToolbar>
      <div className="table-scroll">
        <table className="no-sort">
          <thead><tr><th>الجهاز</th><th>الفرع</th><th>آخر مزامنة</th><th>طلبات لم تُرسل</th><th>أقدم طلب معلّق</th><th>الحالة</th></tr></thead>
          <tbody>
            {p.slice.map(({ d, grp }, i) => (
              <SyncRow key={d.id} d={d} head={g !== 'none' && (i === 0 || p.slice[i - 1].grp !== grp) ? grp : null} />
            ))}
            {!rows.length && <tr><td colSpan={6} className="muted">{filt === 'ATTN' ? '✓ لا أجهزة تحتاج متابعة' : 'لا نتائج'}</td></tr>}
          </tbody>
        </table>
      </div>
      <Pager p={p} />
      <p className="muted small">
        كل جهاز يُبلغ عند كل مزامنة كم طلبًا لم يُرسل بعد. التقارير تُحسب بوقت البيع الفعلي على الجهاز،
        فلا ينتقل بيع من شهر لآخر بسبب تأخر المزامنة.
      </p>
    </div>
  );
}

function SyncRow({ d, head }: { d: DeviceStatus; head: string | null }) {
  return (
    <>
      {head && <tr className="group-row"><td colSpan={6}>{head}</td></tr>}
      <tr>
        <td><strong>{d.name}</strong></td>
        <td className="small">{d.branch.code && <span className="mono muted" dir="ltr">{d.branch.code} · </span>}{d.branch.name}</td>
        <td className="small">{fmt(d.lastSyncAt)}<div className="muted">{ago(d.silentMinutes)}</div></td>
        <td className={d.pendingCount ? 'neg' : ''}>{d.pendingCount}</td>
        <td className="small">{fmt(d.oldestPendingAt)}</td>
        <td>
          {d.state === 'OK' && <span className="badge b-ok">متزامن</span>}
          {d.state === 'PENDING' && <span className="badge b-err">لديه مبيعات لم تُرسل</span>}
          {d.state === 'SILENT' && <span className="badge b-warn">غير متصل منذ مدة</span>}
        </td>
      </tr>
    </>
  );
}

// ───────────────────── إقفال شهر لكل الفروع ─────────────────────

/**
 * فحص جاهزية كل الفروع للشهر دفعة واحدة، ثم إقفال الجاهز منها جماعيًا.
 * الفرع غير المكتمل يُفتح منفردًا لمراجعة أدلته وإقفاله إجباريًا إن لزم.
 */
function MonthCloseCard({ branches, month, setMonth, onOpen, tick, onClosed }: {
  branches: Branch[]; month: string; setMonth: (m: string) => void; onOpen: (branchId: string, month: string) => void; tick: number; onClosed: () => void;
}) {
  const [data, setData] = useState<{ month: string; ended: boolean; rows: CheckAllRow[] } | null>(null);
  const [f, setF] = useState('');
  const [q, setQ] = useState('');
  const [g, setG] = useState<GroupMode>('none');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [single, setSingle] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; skipped?: { branchId: string; reason: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (m: string) => {
    setBusy(true); setError(null);
    try { setData(await api(`/admin/periods/check-all?month=${m}`)); setSel(new Set()); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }, []);
  // إعادة الفحص بعد أي إقفال/إعادة فتح من مكان آخر في الصفحة
  useEffect(() => { if (data && tick) run(data.month); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  const all = data?.rows ?? [];
  const count = (s: CloseStatus) => all.filter((r) => r.status === s).length;
  const tiles: Tile[] = data ? [
    { key: 'READY', label: 'جاهز للإقفال', count: count('READY'), tone: 'ok' },
    { key: 'BLOCKED', label: 'عليه مبيعات لم تُرسل', count: count('BLOCKED'), tone: count('BLOCKED') ? 'err' : 'muted' },
    { key: 'WARN', label: 'لا يمكن تأكيد الاكتمال', count: count('WARN'), tone: count('WARN') ? 'warn' : 'muted', hint: 'جهاز لم يتصل بعد نهاية الشهر، أو فرع بلا جهاز' },
    { key: 'CLOSED', label: 'مقفل', count: count('CLOSED'), tone: 'info' },
    ...(count('NOT_ENDED') ? [{ key: 'NOT_ENDED', label: 'الشهر لم ينتهِ', count: count('NOT_ENDED'), tone: 'muted' as const }] : []),
    { key: '', label: 'كل الفروع', count: all.length, tone: 'muted' },
  ] : [];
  const rows = useMemo(() => all
    .filter((r) => !f || r.status === f)
    .filter((r) => matches(q, r.branch.name, r.branch.code, r.branch.region, r.branch.franchisee))
    .map((r) => ({ r, grp: groupOf(g, r.branch) }))
    .sort((a, b) => a.grp.localeCompare(b.grp, 'ar') || CLOSE_RANK[a.r.status] - CLOSE_RANK[b.r.status] || (a.r.branch.code ?? a.r.branch.name).localeCompare(b.r.branch.code ?? b.r.branch.name, 'ar')),
  [all, f, q, g]);
  const p = usePaged(rows, 50, `${f}|${q}|${g}|${data?.month}`);
  const readyShown = rows.filter((x) => x.r.status === 'READY').map((x) => x.r.branch.id);
  const allReadySelected = readyShown.length > 0 && readyShown.every((id) => sel.has(id));
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  async function closeSelected() {
    const ids = [...sel];
    if (!ids.length || !confirm(`إقفال ${month} لـ ${ids.length} فرع جاهز؟ تُجمَّد أرقامها، وأي مبيعات تصل بعدها تظهر كتسويات متأخرة.`)) return;
    setBusy(true); setError(null); setMsg(null);
    try {
      const r = await post<{ closed: number; skipped: { branchId: string; reason: string }[] }>('/admin/periods/close-batch', { month, branchIds: ids });
      setMsg({ ok: !r.skipped.length, text: `أُقفل ${r.closed} فرع${r.skipped.length ? ` · تعذّر ${r.skipped.length}` : ''}`, skipped: r.skipped });
      onClosed();
      await run(month);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const nameOf = (id: string) => all.find((r) => r.branch.id === id)?.branch.name ?? id;

  return (
    <div className="card mt">
      <h2>إقفال شهر</h2>
      <p className="muted small">
        الإقفال يتأكد أن كل أجهزة الفرع أرسلت مبيعاتها حتى نهاية الشهر، ثم يجمّد أرقامه. أي طلب يصل بعد الإقفال
        بتاريخ داخل الشهر لا يغيّر الأرقام المقفلة بصمت، بل يظهر كـ«تسوية متأخرة» لمراجعتها.
      </p>
      <div className="toolbar">
        <label className="inline">الشهر <input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setData(null); }} /></label>
        <button className="btn primary" disabled={busy || !month} onClick={() => run(month)}>{busy && !data ? 'جارٍ الفحص…' : 'فحص كل الفروع'}</button>
        <span className="muted small">أو فرع واحد:</span>
        <BranchPicker branches={branches} value={single} onChange={setSingle} placeholder="اختر فرعًا" minWidth={200} />
        <button className="btn" disabled={!single || !month} onClick={() => onOpen(single, month)}>فحص الفرع</button>
      </div>
      <ErrorBox error={error} />
      {msg && (
        <div className={msg.ok ? 'ok-box' : 'warn-box'}>
          {msg.text}
          {!!msg.skipped?.length && <ul className="small">{msg.skipped.slice(0, 10).map((s) => <li key={s.branchId}>{nameOf(s.branchId)}: {s.reason}</li>)}</ul>}
        </div>
      )}
      {data && (
        <>
          <FilterTiles tiles={tiles} value={f} onChange={setF} />
          <ListToolbar q={q} onQ={setQ} groupBy={g} onGroupBy={(x) => setG(x as GroupMode)} groupOptions={GROUPS} />
          {count('READY') > 0 && (
            <div className="bulkbar">
              <label className="inline"><input type="checkbox" checked={allReadySelected}
                onChange={(e) => setSel((s) => { const n = new Set(s); for (const id of readyShown) { if (e.target.checked) n.add(id); else n.delete(id); } return n; })} />
                تحديد كل الجاهز في القائمة ({readyShown.length})</label>
              <span className="muted small">المحدد: {sel.size}</span>
              <button className="btn primary" disabled={busy || !sel.size} onClick={closeSelected}>إقفال المحدد ({sel.size})</button>
            </div>
          )}
          <div className="table-scroll">
            <table className="no-sort">
              <thead><tr><th style={{ width: 32 }}></th><th>الفرع</th><th>الحالة</th><th>السبب</th><th>طلبات الشهر</th><th>مبيعات الشهر</th><th></th></tr></thead>
              <tbody>
                {p.slice.map(({ r, grp }, i) => (
                  <MonthRow key={r.branch.id} r={r} head={g !== 'none' && (i === 0 || p.slice[i - 1].grp !== grp) ? grp : null}
                    checked={sel.has(r.branch.id)} onToggle={() => toggle(r.branch.id)} onOpen={() => onOpen(r.branch.id, data.month)} />
                ))}
                {!rows.length && <tr><td colSpan={7} className="muted">لا نتائج</td></tr>}
              </tbody>
            </table>
          </div>
          <Pager p={p} />
        </>
      )}
    </div>
  );
}

function MonthRow({ r, head, checked, onToggle, onOpen }: { r: CheckAllRow; head: string | null; checked: boolean; onToggle: () => void; onOpen: () => void }) {
  return (
    <>
      {head && <tr className="group-row"><td colSpan={7}>{head}</td></tr>}
      <tr>
        <td>{r.status === 'READY' && <input type="checkbox" checked={checked} onChange={onToggle} aria-label={`تحديد ${r.branch.name}`} />}</td>
        <td><strong>{r.branch.name}</strong>{r.branch.code && <div className="muted small mono" dir="ltr">{r.branch.code}</div>}</td>
        <td>
          <span className={`badge ${CLOSE_STATUS[r.status][0]}`}>{CLOSE_STATUS[r.status][1]}</span>
          {r.forced && <span className="badge b-warn">إجباري</span>}
        </td>
        <td className="small" title={r.issues.join('\n')}>
          {r.status === 'CLOSED' ? `أُقفل ${fmt(r.closedAt)}` : r.issues[0] ?? (r.status === 'READY' ? `${r.devices} جهاز مكتمل` : '—')}
          {r.issues.length > 1 && <span className="muted"> (+{r.issues.length - 1})</span>}
        </td>
        <td>{r.orders}</td>
        <td>{sar(r.total)}</td>
        <td><button className="btn small" onClick={onOpen}>التفاصيل</button></td>
      </tr>
    </>
  );
}

// ───────────────────── الأشهر المقفلة ─────────────────────

function ClosedMonthsCard({ tick, branches, onLate, onReopen }: {
  tick: number; branches: Branch[]; onLate: (c: Close) => void; onReopen: (c: Close) => void;
}) {
  const [month, setMonth] = useState(lastMonth());
  const [branchId, setBranchId] = useState('');
  const [rows, setRows] = useState<Close[]>([]);
  const [q, setQ] = useState('');
  const [onlyLate, setOnlyLate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const qs = new URLSearchParams({ ...(month ? { month } : {}), ...(branchId ? { branchId } : {}) });
    api<Close[]>(`/admin/periods?${qs}`).then(setRows).catch((e) => setError(e.message));
  }, [month, branchId, tick]);
  const shown = useMemo(() => rows.filter((c) => (!onlyLate || c.lateOrders > 0) && matches(q, c.branch, c.branchCode, c.month)), [rows, onlyLate, q]);
  const p = usePaged(shown, 50, `${q}|${onlyLate}|${month}|${branchId}`);
  const tot = shown.reduce((s, c) => ({ orders: s.orders + c.snapshot.orders, total: s.total + c.snapshot.total, late: s.late + c.lateOrders }), { orders: 0, total: 0, late: 0 });

  return (
    <div className="card mt">
      <div className="card-head">
        <h2>الأشهر المقفلة</h2>
        <span className="muted small">{shown.length} إقفال · {tot.orders} طلب · {sar(tot.total)}{tot.late ? ` · ${tot.late} تسوية متأخرة` : ''}</span>
      </div>
      <div className="toolbar">
        <label className="inline">الشهر <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        <button className={`btn small ${month ? '' : 'on'}`} onClick={() => setMonth('')}>كل الأشهر</button>
        <BranchPicker branches={branches} value={branchId} onChange={setBranchId} allLabel="كل الفروع" minWidth={180} />
        <input type="search" placeholder="بحث…" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="inline check"><input type="checkbox" checked={onlyLate} onChange={(e) => setOnlyLate(e.target.checked)} /> فيها تسويات متأخرة فقط</label>
      </div>
      <ErrorBox error={error} />
      <div className="table-scroll">
        <table className="no-sort">
          <thead><tr><th>الشهر</th><th>الفرع</th><th>الطلبات</th><th>المبيعات المقفلة</th><th>الضريبة</th><th>تسويات متأخرة</th><th>أُقفل في</th><th></th></tr></thead>
          <tbody>
            {p.slice.map((c) => (
              <tr key={c.id}>
                <td><strong dir="ltr">{c.month}</strong>{c.forced && <span className="badge b-warn">إقفال إجباري</span>}</td>
                <td className="small">{c.branchCode && <span className="mono muted" dir="ltr">{c.branchCode} · </span>}{c.branch}</td>
                <td>{c.snapshot.orders}</td>
                <td>{sar(c.snapshot.total)}</td>
                <td>{sar(c.snapshot.vat)}</td>
                <td>
                  {c.lateOrders
                    ? <button className="btn small" onClick={() => onLate(c)}><span className="neg">{c.lateOrders} طلب · {sar(c.lateTotal)}</span></button>
                    : <span className="muted small">لا يوجد</span>}
                </td>
                <td className="small">{fmt(c.closedAt)}</td>
                <td><button className="btn ghost small" onClick={() => onReopen(c)}>إعادة فتح</button></td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={8} className="muted">{month ? `لا إقفالات لشهر ${month}` : 'لم يُقفل أي شهر بعد'}</td></tr>}
          </tbody>
        </table>
      </div>
      <Pager p={p} />
    </div>
  );
}
