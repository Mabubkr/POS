'use client';

import { useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import ScopeFilters, { Scope, emptyScope, scopeQuery } from '../../components/ScopeFilters';
import SyncRejections from '../../components/SyncRejections';
import { api, Branch, businessToday, canAny, getSession, post, sar } from '../../lib/api';

interface Day {
  id: string; branchId: string; date: string; status: 'OPEN' | 'CLOSED'; closedAt: string | null; lateOrders: number;
  dayStart: string; dayEnd: string; waiting: string | null;
  orders: number; sales: number; subtotal: number; vat: number; discount: number;
  refundOrders: number; refunds: number; refundVat: number; voidedOrders: number; voided: number;
  net: number; netVat: number; byMethod: Record<string, number>;
  byTender?: { code: string; name: string; count: number; total: number }[];
  shifts: number; openShifts: number; openingCash: number; expectedCash: number; countedCash: number; cashDifference: number;
  cashIn?: number; cashOut?: number;
  firstOpenedAt: string | null; lastClosedAt: string | null;
}
interface Resp { today: string; cutoffMinutes: number; days: Day[] }
interface ShiftRow {
  id: string; user: string | null; openedAt: string; closedAt: string | null; openingCash: number;
  expectedCash: number | null; closingCash: number | null; difference: number | null;
  correction: { original: number | null; at: string; by: string | null; reason: string | null } | null;
  /** أصناف حذفها الكاشير من طلبات لم تُدفع: عدد الوحدات وقيمتها */
  removals: { units: number; value: number };
}
interface RemovalRow { id: string; name: string; unitPrice: number; quantity: number; cartTotal: number; removedAt: string }
interface CashMove {
  id: string; type: 'IN' | 'OUT'; reason: string; reasonLabel: string; amount: number; note: string | null; reference: string | null;
  createdAt: string; user: string | null; approvedBy: string | null;
}

const METHODS: Record<string, string> = { CASH: 'نقدًا', CARD: 'بطاقة', ONLINE: 'أونلاين', OTHER: 'أخرى' };
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const time = (iso: string | null) => iso
  ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
  : '—';
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('ar-SA-u-ca-gregory-nu-latn', { weekday: 'short', day: 'numeric', month: 'numeric', timeZone: 'UTC' });
const diffCls = (n: number) => (n < 0 ? 'neg' : n > 0 ? 'pos' : '');

export default function DaysPage() {
  const today = businessToday(getSession()?.company.dayCutoffMinutes);
  const [from, setFrom] = useState(addDays(today, -6));
  const [to, setTo] = useState(today);
  const [scope, setScope] = useState<Scope>(emptyScope);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [data, setData] = useState<Resp | null>(null);
  const [open, setOpen] = useState<Day | null>(null);
  const [moves, setMoves] = useState<CashMove[] | null>(null);
  useEffect(() => {
    setMoves(null);
    if (open && (open.cashIn || open.cashOut)) api<CashMove[]>(`/admin/business-days/${open.id}/cash-movements`).then(setMoves).catch(() => setMoves([]));
  }, [open]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  // ورديات اليوم المفتوح، وتصحيح النقد المعدود لإحداها
  const [shifts, setShifts] = useState<ShiftRow[] | null>(null);
  const [recount, setRecount] = useState<{ shift: ShiftRow; amount: string; reason: string } | null>(null);
  const [recountError, setRecountError] = useState<string | null>(null);
  const [removals, setRemovals] = useState<{ shift: ShiftRow; rows: RemovalRow[] | null } | null>(null);
  const showRemovals = (shift: ShiftRow) => {
    setRemovals({ shift, rows: null });
    api<RemovalRow[]>(`/admin/business-days/shifts/${shift.id}/removals`).then((rows) => setRemovals({ shift, rows })).catch(() => setRemovals({ shift, rows: [] }));
  };
  const canRecount = canAny(getSession(), ['shifts.recount']);
  useEffect(() => {
    setShifts(null);
    if (open) api<ShiftRow[]>(`/admin/business-days/${open.id}/shifts`).then(setShifts).catch(() => setShifts([]));
  }, [open, reload]);
  // بعد التصحيح تُعاد قراءة الأيام: نافذة اليوم المفتوح تأخذ أرقامه الجديدة
  useEffect(() => {
    if (!open || !data) return;
    const fresh = data.days.find((x) => x.id === open.id);
    if (fresh && fresh !== open) setOpen(fresh);
  }, [data]);
  async function saveRecount() {
    if (!recount) return;
    setRecountError(null);
    const counted = Math.round(parseFloat(recount.amount.replace(',', '.')) * 100);
    if (!Number.isFinite(counted) || counted < 0) return setRecountError('أدخل المبلغ المعدود بالريال');
    try {
      await post(`/admin/business-days/shifts/${recount.shift.id}/recount`, { counted, reason: recount.reason.trim() });
      setRecount(null);
      setReload((n) => n + 1);
    } catch (e) {
      setRecountError((e as Error).message);
    }
  }

  useEffect(() => {
    setLoading(true);
    setError(null);
    api<Resp>(`/admin/business-days?${new URLSearchParams({ from, to, ...scopeQuery(scope) })}`)
      .then(setData).catch((e) => setError(e.message)).finally(() => setLoading(false));
  }, [from, to, scope, reload]);

  const bName = (id: string) => {
    const b = branches.find((x) => x.id === id);
    return b ? `${b.code ? `${b.code} · ` : ''}${b.name}` : '';
  };
  const days = data?.days ?? [];
  const tot = useMemo(() => days.reduce((t, d) => ({
    net: t.net + d.net, refunds: t.refunds + d.refunds, vat: t.vat + d.netVat, cash: t.cash + d.cashDifference,
    orders: t.orders + d.orders, open: t.open + (d.status === 'OPEN' ? 1 : 0), late: t.late + d.lateOrders,
  }), { net: 0, refunds: 0, vat: 0, cash: 0, orders: 0, open: 0, late: 0 }), [days]);
  const startLabel = data ? (data.cutoffMinutes ? `${data.cutoffMinutes / 60}:00 ص` : 'منتصف الليل') : '';

  return (
    <Shell title="نهاية اليوم" exportInfo={`أيام العمل ${from} ← ${to}`}>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="الفترة">
          {[['اليوم', today, today], ['أمس', addDays(today, -1), addDays(today, -1)], ['7 أيام', addDays(today, -6), today], ['30 يومًا', addDays(today, -29), today]].map(([l, f, t]) => (
            <button key={l} className={`btn small ${from === f && to === t ? 'on' : ''}`} onClick={() => { setFrom(f); setTo(t); }}>{l}</button>
          ))}
        </div>
        <label className="inline">من <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
        <label className="inline">إلى <input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        <ScopeFilters value={scope} onChange={setScope} onBranches={setBranches} />
        {loading && <span className="muted small">جارٍ التحميل…</span>}
      </div>
      <ErrorBox error={error} />
      <SyncRejections />

      <p className="muted small" style={{ marginTop: 0 }}>
        يبدأ يوم العمل {startLabel} وينتهي في الموعد نفسه من اليوم التالي، ووردية الليل كلها تتبع يوم فتحها.
        يُقفل اليوم تلقائيًا بعد انتهائه وإغلاق كل وردياته ووصول كل طلبات أجهزته، وأرقامه المقفلة هي مرجع الترحيل اليومي.
      </p>

      <section className="kpis">
        <div className="kpi"><span className="kpi-label">صافي المبيعات</span><strong className="kpi-value">{sar(tot.net)}</strong><span className="muted small">{tot.orders.toLocaleString('en-US')} طلب</span></div>
        <div className="kpi"><span className="kpi-label">المرتجعات</span><strong className="kpi-value">{sar(tot.refunds)}</strong></div>
        <div className="kpi"><span className="kpi-label">ضريبة المخرجات</span><strong className="kpi-value">{sar(tot.vat)}</strong></div>
        <div className="kpi"><span className="kpi-label">عجز / زيادة الصندوق</span><strong className={`kpi-value ${diffCls(tot.cash)}`}>{sar(tot.cash)}</strong></div>
        <div className="kpi"><span className="kpi-label">أيام مفتوحة</span><strong className="kpi-value">{tot.open}</strong>{tot.late > 0 && <span className="warn-text small">{tot.late} طلب وصل بعد الإقفال</span>}</div>
      </section>

      <div className="card mt">
        <table>
          <thead>
            <tr><th>يوم العمل</th><th>الفرع</th><th>البداية</th><th>النهاية</th><th>الورديات</th><th>المبيعات</th><th>المرتجعات</th><th>الصافي</th><th>الضريبة</th><th>فرق الصندوق</th><th>الحالة</th></tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.id} className="clickable" onClick={() => setOpen(d)} title="التفاصيل">
                <td><strong>{dayLabel(d.date)}</strong><div className="muted small" dir="ltr">{d.date}</div></td>
                <td className="small">{bName(d.branchId)}</td>
                <td className="small" dir="ltr">{time(d.firstOpenedAt)}</td>
                <td className="small" dir="ltr">{time(d.lastClosedAt)}</td>
                <td>{d.shifts}{d.openShifts > 0 && <span className="muted small"> ({d.openShifts} مفتوحة)</span>}</td>
                <td>{sar(d.sales)}</td>
                <td>{d.refunds ? sar(-d.refunds) : '—'}</td>
                <td><strong>{sar(d.net)}</strong></td>
                <td>{sar(d.netVat)}</td>
                <td className={diffCls(d.cashDifference)}>{d.cashDifference ? sar(d.cashDifference) : '—'}</td>
                <td>
                  {d.status === 'CLOSED'
                    ? <span className="badge b-ok">مقفل</span>
                    : <span className={`badge ${d.date === data?.today ? 'b-wait' : 'b-warn'}`} title={d.waiting ?? ''}>مفتوح</span>}
                  {d.status === 'OPEN' && d.waiting && <div className="muted small">{d.waiting}</div>}
                  {d.lateOrders > 0 && <div className="warn-text small">{d.lateOrders} متأخر</div>}
                </td>
              </tr>
            ))}
            {!days.length && !loading && <tr><td colSpan={11} className="muted">لا توجد أيام عمل في هذه الفترة</td></tr>}
          </tbody>
        </table>
      </div>

      {open && (
        <Modal title={`${bName(open.branchId)} — يوم ${open.date}`} onClose={() => setOpen(null)}
          footer={<>
            <ErrorBox error={error} />
            {open.status === 'OPEN' && open.waiting === 'اليوم لم ينتهِ بعد' && (
              <button className="btn primary" onClick={async () => {
                if (!confirm('إقفال يوم العمل الآن؟ أي وردية تُفتح بعده في الفرع تتبع اليوم التالي.')) return;
                try { await post(`/admin/business-days/${open.id}/close`, {}); setOpen(null); setReload((n) => n + 1); }
                catch (e) { setError((e as Error).message); }
              }}>إقفال اليوم الآن</button>
            )}
            <button className="btn" onClick={() => setOpen(null)}>إغلاق</button>
          </>}>
          <table className="kv">
            <tbody>
              <tr><th>الحالة</th><td>{open.status === 'CLOSED' ? `مقفل ${time(open.closedAt)}` : `مفتوح — ${open.waiting ?? ''}`}</td></tr>
              <tr><th>حدود اليوم</th><td dir="ltr">{time(open.dayStart)} → {time(open.dayEnd)}</td></tr>
              <tr><th>الطلبات المدفوعة</th><td>{open.orders} · {sar(open.sales)}</td></tr>
              <tr><th>الصافي قبل الضريبة</th><td>{sar(open.subtotal - (open.refunds - open.refundVat))}</td></tr>
              <tr><th>الخصومات (صافي)</th><td>{sar(open.discount)}</td></tr>
              <tr><th>المرتجعات</th><td>{open.refundOrders} · {sar(open.refunds)}</td></tr>
              <tr><th>الملغاة قبل الدفع</th><td>{open.voidedOrders} · {sar(open.voided)}</td></tr>
              <tr><th>صافي المبيعات</th><td><strong>{sar(open.net)}</strong> (ضريبة {sar(open.netVat)})</td></tr>
            </tbody>
          </table>
          <h3>حسب طريقة الدفع (بعد المرتجعات)</h3>
          <table className="kv">
            <tbody>
              {open.byTender
                ? open.byTender.map((t) => <tr key={t.code}><th>{t.name} <span className="muted small mono">{t.code}</span></th><td>{sar(t.total)}{t.count > 0 && <span className="muted small"> · {t.count} عملية</span>}</td></tr>)
                : Object.entries(open.byMethod).map(([m, v]) => <tr key={m}><th>{METHODS[m] ?? m}</th><td>{sar(v)}</td></tr>)}
              {!Object.keys(open.byMethod).length && <tr><td className="muted">لا مدفوعات</td></tr>}
            </tbody>
          </table>
          <h3>الصندوق ({open.shifts} وردية)</h3>
          <table className="kv">
            <tbody>
              <tr><th>العهدة الافتتاحية</th><td>{sar(open.openingCash)}</td></tr>
              {!!open.cashIn && <tr><th>نقد أُدخل للدرج</th><td>{sar(open.cashIn)}</td></tr>}
              {!!open.cashOut && <tr><th>نقد أُخرج من الدرج</th><td>{sar(-open.cashOut)}</td></tr>}
              <tr><th>النقد المتوقع (الورديات المغلقة)</th><td>{sar(open.expectedCash)}</td></tr>
              <tr><th>النقد المعدود</th><td>{sar(open.countedCash)}</td></tr>
              <tr><th>العجز / الزيادة</th><td className={diffCls(open.cashDifference)}><strong>{sar(open.cashDifference)}</strong></td></tr>
            </tbody>
          </table>
          <h3>الورديات</h3>
          {!shifts && <p className="muted small">جارٍ التحميل…</p>}
          {shifts && !shifts.length && <p className="muted small">لا ورديات في هذا اليوم</p>}
          {shifts && shifts.length > 0 && (
            <table>
              <thead><tr><th>الكاشير</th><th>من → إلى</th><th>المتوقع</th><th>المعدود</th><th>الفرق</th><th title="أصناف حُذفت من طلبات لم تُدفع">حذف قبل الدفع</th>{canRecount && <th></th>}</tr></thead>
              <tbody>
                {shifts.map((s) => (
                  <tr key={s.id}>
                    <td>{s.user ?? '—'}</td>
                    <td className="small" dir="ltr">{time(s.openedAt)} → {s.closedAt ? time(s.closedAt) : 'مفتوحة'}</td>
                    <td>{s.expectedCash != null ? sar(s.expectedCash) : '—'}</td>
                    <td>
                      {s.closingCash != null ? sar(s.closingCash) : '—'}
                      {s.correction && (
                        <div className="muted small" title={s.correction.reason ?? ''}>
                          مصحَّح من {sar(s.correction.original ?? 0)} بواسطة {s.correction.by ?? '—'}: {s.correction.reason}
                        </div>
                      )}
                    </td>
                    <td className={s.difference != null ? diffCls(s.difference) : ''}>{s.difference != null ? sar(s.difference) : '—'}</td>
                    <td>
                      {s.removals.units > 0
                        ? <button className="btn small" onClick={() => showRemovals(s)}>{s.removals.units} وحدة · {sar(s.removals.value)}</button>
                        : <span className="muted">—</span>}
                    </td>
                    {canRecount && (
                      <td>
                        {s.closedAt && (
                          <button className="btn small" onClick={() => { setRecountError(null); setRecount({ shift: s, amount: s.closingCash != null ? (s.closingCash / 100).toFixed(2) : '', reason: '' }); }}>
                            تصحيح العدّ
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {removals && (
            <Modal size="wide" title={`أصناف حُذفت قبل الدفع — وردية ${removals.shift.user ?? ''}`} onClose={() => setRemovals(null)} footer={<button className="btn" onClick={() => setRemovals(null)}>إغلاق</button>}>
              <p className="muted small">الحذف الطبيعي كثير (العميل غيّر رأيه أو خطأ في الصنف)؛ المهم النمط: كاشير يحذف أكثر من زملائه، أو أصناف بعد قبض الثمن. تُقارن الكاشيرات تلقائيًا في «التحليلات الذكية».</p>
              {!removals.rows && <p className="muted small">جارٍ التحميل…</p>}
              {removals.rows && !removals.rows.length && <p className="muted small">لا حذف مسجّل</p>}
              {removals.rows && removals.rows.length > 0 && (
                <table>
                  <thead><tr><th>الوقت</th><th>الصنف</th><th>سعر الوحدة</th><th>إجمالي السلة قبل الحذف</th></tr></thead>
                  <tbody>
                    {removals.rows.map((r) => (
                      <tr key={r.id}>
                        <td className="small" dir="ltr">{time(r.removedAt)}</td>
                        <td>{r.name}{r.quantity > 1 && <span className="muted small"> × {r.quantity}</span>}</td>
                        <td>{sar(r.unitPrice)}</td>
                        <td>{sar(r.cartTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Modal>
          )}
          {recount && (
            <div className="card mt">
              <strong>تصحيح النقد المعدود — وردية {recount.shift.user ?? ''}</strong>
              <p className="muted small">
                المتوقع {recount.shift.expectedCash != null ? sar(recount.shift.expectedCash) : '—'}، والمسجّل حاليًا {recount.shift.closingCash != null ? sar(recount.shift.closingCash) : '—'}.
                يبقى الرقم الأصلي ظاهرًا مع اسمك والسبب، ويُسجَّل في سجل التدقيق.
              </p>
              <div className="row-2">
                <label>المبلغ المعدود الصحيح (ريال)
                  <input dir="ltr" inputMode="decimal" value={recount.amount} onChange={(e) => setRecount({ ...recount, amount: e.target.value })} />
                </label>
                <label>السبب *
                  <input value={recount.reason} placeholder="مثل: نقد في الدرج الثاني لم يُعدّ" onChange={(e) => setRecount({ ...recount, reason: e.target.value })} />
                </label>
              </div>
              <ErrorBox error={recountError} />
              <div className="row-actions mt">
                <button className="btn primary" disabled={recount.reason.trim().length < 3 || !recount.amount} onClick={saveRecount}>حفظ التصحيح</button>
                <button className="btn" onClick={() => setRecount(null)}>إلغاء</button>
              </div>
            </div>
          )}
          {moves && moves.length > 0 && (
            <>
              <h3>حركات النقد</h3>
              <table>
                <thead><tr><th>الوقت</th><th>الحركة</th><th>المبلغ</th><th>بواسطة</th><th>ملاحظة</th></tr></thead>
                <tbody>
                  {moves.map((m) => (
                    <tr key={m.id}>
                      <td className="small" dir="ltr">{time(m.createdAt)}</td>
                      <td>{m.reasonLabel}{m.reference && <div className="muted small" dir="ltr">#{m.reference}</div>}</td>
                      <td className={m.type === 'OUT' ? 'neg' : 'pos'}>{sar(m.type === 'OUT' ? -m.amount : m.amount)}</td>
                      <td className="small">{m.user}{m.approvedBy && <div className="muted small">بموافقة {m.approvedBy}</div>}</td>
                      <td className="small">{m.note ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {open.lateOrders > 0 && <p className="warn-text small">{open.lateOrders} طلب وصل أو تغيّر بعد إقفال اليوم، والأرقام أعلاه تشمله.</p>}
        </Modal>
      )}
    </Shell>
  );
}
