'use client';
import { BranchPicker } from '../../components/SearchSelect';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { useFrame } from '../../components/AppFrame';
import { API_ORIGIN, api, Branch, canAny, getToken, post, sar } from '../../lib/api';
import {
  BOXES, CREDIT_STATUS, CreditNote, DELIVERY_MODE, packLabel, STATUS, Suggestion, SupplyLine, SupplyRequest, SupplyRow, Waiting,
} from '../../lib/supply';
import { arDays } from '../../lib/arabic';
import { lastDays, usePaged } from '../../lib/paged';
import { MoreRows, WindowBar } from '../../components/ListWindow';

type Tab = 'OPEN' | Waiting | 'DONE';
const DONE = ['RECEIVED', 'REJECTED', 'CANCELLED'];
const fmtDate = (d: string | null) => (d ? new Date(d).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' }) : '');

/** طلبات التوريد: كل جهة ترى صندوقها (المراجعة، الاعتماد، الصرف، الاستلام) وتعمل عليه */
export default function SupplyPage() {
  const { session } = useFrame();
  const can = (p: string) => canAny(session, [p]);
  const [rows, setRows] = useState<SupplyRow[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [tab, setTab] = useState<Tab>('OPEN');
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      // المفتوحة كلها (صناديق العمل)، والمنتهية تُجلب بالفترة والصفحات عند فتح تبويبها
      const [r, b] = await Promise.all([api<SupplyRow[]>('/admin/supply/requests?state=open'), api<Branch[]>('/admin/branches')]);
      setRows(r); setBranches(b);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // الصندوق الأول الذي يملك المستخدم صلاحيته ويحوي طلبات
  useEffect(() => {
    const mine = BOXES.find((b) => can(b.perm) && rows.some((r) => r.waitingFor === b.key));
    if (mine && tab === 'OPEN') setTab(mine.key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.length]);

  const [win, setWin] = useState(lastDays(30));
  const done = usePaged<SupplyRow>(tab === 'DONE' ? '/admin/supply/requests?state=done' : null, win);
  const shown = tab === 'DONE' ? done.rows : rows.filter((r) => (tab === 'OPEN' ? !DONE.includes(r.status) : r.waitingFor === tab));
  const count = (w: Waiting) => rows.filter((r) => r.waitingFor === w).length;
  const stores = branches.filter((b) => (b.locationType ?? 'STORE') === 'STORE' && b.status !== 'CLOSED');

  return (
    <Shell title="طلبات التوريد" actions={can('supply.request') && <button className="btn primary" disabled={!stores.length} onClick={() => setCreating(true)}>+ طلب توريد</button>}>
      <div className="tabs">
        <button className={`tab ${tab === 'OPEN' ? 'on' : ''}`} onClick={() => setTab('OPEN')}>المفتوحة</button>
        {BOXES.map((b) => (
          <button key={b.key} className={`tab ${tab === b.key ? 'on' : ''}`} onClick={() => setTab(b.key)}>
            {b.label} ({b.who}){count(b.key) ? ` · ${count(b.key)}` : ''}
          </button>
        ))}
        <button className={`tab ${tab === 'DONE' ? 'on' : ''}`} onClick={() => setTab('DONE')}>المنتهية</button>
      </div>
      <ErrorBox error={openId || creating ? null : error} />
      {can('supply.approve') && <PendingCredits key={rows.map((r) => r.status).join()} onOpen={setOpenId} />}

      {tab === 'DONE' && <WindowBar win={win} onChange={setWin} branches={branches} />}
      <div className="card">
        <table>
          <thead><tr><th>الرقم</th><th>الفرع</th><th>من</th><th>الأصناف</th><th>القيمة</th><th>الحالة</th><th>أُرسل</th></tr></thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => setOpenId(r.id)}>
                <td dir="ltr"><code>{r.number}</code>{r.urgent && <span className="badge b-warn" style={{ marginInlineStart: 6 }}>عاجل</span>}</td>
                <td>{r.branchName}{r.franchiseeId && <span className="muted small"> · امتياز</span>}</td>
                <td className="small">{r.sourceName}<div className="muted">{DELIVERY_MODE[r.deliveryMode]}</div></td>
                <td>{r.lines}</td>
                <td>{r.franchiseeId && r.totalAmount ? sar(r.totalAmount) : r.costValue ? <span className="muted">{sar(r.costValue)} تكلفة</span> : '—'}</td>
                <td><span className={`badge ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span></td>
                <td className="small">{fmtDate(r.submittedAt ?? r.createdAt)}{r.via === 'CASHIER' && <div className="muted">من الكاشير</div>}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={7} className="muted">لا توجد طلبات هنا</td></tr>}
          </tbody>
        </table>
        {tab === 'DONE' && <MoreRows shown={shown.length} hasMore={done.hasMore} loading={done.loading} onMore={done.more} />}
      </div>

      {creating && <NewRequest stores={stores} onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); load(); setOpenId(id); }} />}
      {openId && <RequestView id={openId} can={can} onClose={() => setOpenId(null)} onChanged={() => { load(); if (tab === 'DONE') done.reload(); }} />}
    </Shell>
  );
}

/** طلب جديد: الكميات المقترحة جاهزة، والمستخدم يعدّلها */
function NewRequest({ stores, onClose, onDone }: { stores: Branch[]; onClose: () => void; onDone: (id: string) => void }) {
  const [branchId, setBranchId] = useState(stores[0]?.id ?? '');
  const [sug, setSug] = useState<Suggestion | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [all, setAll] = useState(false);
  const [urgent, setUrgent] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!branchId) return;
    setSug(null);
    api<Suggestion>(`/admin/supply/suggest/${branchId}`)
      .then((s) => {
        setSug(s);
        setQty(Object.fromEntries(s.items.filter((i) => Number(i.suggested) > 0).map((i) => [i.itemId, i.suggested])));
      })
      .catch((e) => setError((e as Error).message));
  }, [branchId]);

  const items = useMemo(() => (sug?.items ?? []).filter((i) => all || Number(i.suggested) > 0 || i.minQty || Number(qty[i.itemId] || 0) > 0), [sug, all, qty]);
  const branch = stores.find((b) => b.id === branchId);

  async function send(submit: boolean) {
    setBusy(true); setError(null);
    try {
      const lines = Object.entries(qty).filter(([, q]) => Number(q) > 0)
        .map(([itemId, quantity]) => ({ itemId, quantity, suggestedQty: sug?.items.find((i) => i.itemId === itemId)?.suggested ?? null }));
      const r = await post<SupplyRequest>('/admin/supply/requests', { branchId, urgent, note, lines, submit });
      onDone(r.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal size="wide" title="طلب توريد" onClose={onClose}
      footer={<>
        <ErrorBox error={error} />
        <button className="btn" onClick={onClose}>إلغاء</button>
        <button className="btn" disabled={busy} onClick={() => send(false)}>حفظ كمسودة</button>
        <button className="btn primary" disabled={busy} onClick={() => send(true)}>إرسال الطلب</button>
      </>}>
      <div className="fields">
        <div className="row-2">
          <label>الفرع
            <BranchPicker branches={stores} value={branchId} onChange={(v) => setBranchId(v)} />
          </label>
          <label>ملاحظة للمستودع<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
        </div>
        {branch && !branch.supplySourceId && <div className="error-box">لم يُحدَّد المستودع الذي يورّد لهذا الفرع. حدده من «الفروع والأجهزة».</div>}
        <label className="check"><input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> طلب عاجل خارج موعد التوريد</label>
      </div>

      <div className="preview-head">
        <h3>الأصناف</h3>
        <label className="check small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> إظهار كل الأصناف</label>
      </div>
      {sug && <p className="muted small">المقترح من مستويات الفرع، أو من استهلاك آخر 4 أسابيع لتغطية {arDays(sug.coverDays)}، ناقص الرصيد وما في الطريق.</p>}
      <div className="table-scroll">
        <table>
          <thead><tr><th>الصنف</th><th>الرصيد</th><th>في الطريق</th><th>الحد الأدنى / الأعلى</th><th>المقترح</th><th>المطلوب</th></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.itemId}>
                <td>{i.name}</td>
                <td className="small">{packLabel(i.onHand, i.baseUnit, i.packUnit, i.packFactor)}</td>
                <td className="small">{Number(i.pending) ? packLabel(i.pending, i.baseUnit, i.packUnit, i.packFactor) : '—'}</td>
                <td className="small">{i.minQty ? `${packLabel(i.minQty, i.baseUnit, i.packUnit, i.packFactor)} / ${packLabel(i.maxQty, i.baseUnit, i.packUnit, i.packFactor)}` : '—'}</td>
                <td className="small">{Number(i.suggested) ? packLabel(i.suggested, i.baseUnit, i.packUnit, i.packFactor) : '—'}</td>
                <td className="nowrap">
                  <input dir="ltr" className="narrow" inputMode="decimal" aria-label={`كمية ${i.name}`} value={qty[i.itemId] ?? ''}
                    onChange={(e) => setQty({ ...qty, [i.itemId]: e.target.value.replace(/[^\d.]/g, '') })} /> {i.baseUnit}
                </td>
              </tr>
            ))}
            {sug && !items.length && <tr><td colSpan={6} className="muted">لا اقتراحات الآن. فعّل «إظهار كل الأصناف» لإضافة ما تحتاجه.</td></tr>}
            {!sug && <tr><td colSpan={6} className="muted">جارٍ التحميل…</td></tr>}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

interface Reason { code: string; label: string; requiresNote: boolean }

/** تفاصيل الطلب والإجراء المتاح في مرحلته */
function RequestView({ id, can, onClose, onChanged }: { id: string; can: (p: string) => boolean; onClose: () => void; onChanged: () => void }) {
  const [r, setR] = useState<SupplyRequest | null>(null);
  const [vals, setVals] = useState<Record<string, { qty: string; reason: string; code?: string; expiry: string; price: string; priceReason: string }>>({});
  // أسباب النقص من الإعدادات (قائمة قابلة للتحرير)
  const [reasons, setReasons] = useState<Reason[]>([]);
  const [handedTo, setHandedTo] = useState('');
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fill = (x: SupplyRequest) => {
    setR(x);
    const base = (l: SupplyLine) =>
      x.status === 'ISSUED' ? l.issuedQty : x.status === 'APPROVED' ? (l.approvedQty ?? l.requestedQty) : (l.approvedQty ?? l.requestedQty);
    // السعر بالريال للوحدة الأساسية (فرع امتياز): يبدأ بسعر الفاتورة، وتغييره يستلزم سببًا
    setVals(Object.fromEntries(x.lines.map((l) => [l.id, { qty: String(Number(base(l) ?? 0)), reason: '', expiry: '', price: l.unitPrice ? String(Number(l.unitPrice) / 100) : '', priceReason: '' }])));
  };
  useEffect(() => { api<SupplyRequest>(`/admin/supply/requests/${id}`).then(fill).catch((e) => setError((e as Error).message)); }, [id]);
  useEffect(() => { api<Reason[]>('/admin/reasons?kind=RECEIPT_SHORT').then(setReasons).catch(() => undefined); }, []);

  async function act(path: string, body: unknown) {
    setBusy(true); setError(null);
    try {
      fill(await post<SupplyRequest>(`/admin/supply/requests/${id}/${path}`, body));
      setRejecting(null);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!r) return <Modal title="طلب توريد" onClose={onClose}><ErrorBox error={error} />{!error && <p className="muted">جارٍ التحميل…</p>}</Modal>;

  const w = r.waitingFor;
  const editQty = (w === 'REVIEW' && can('supply.review')) || (w === 'APPROVE' && can('supply.approve'));
  const issuing = w === 'ISSUE' && can('supply.issue');
  const receiving = w === 'RECEIVE' && can('supply.receive');
  const editable = editQty || issuing || receiving;
  const qtyHead = editQty ? 'المعتمد' : issuing ? 'المصروف' : receiving ? 'المستلم' : '';
  const lines = (key: 'approvedQty' | 'issuedQty' | 'receivedQty') => r.lines.map((l) => ({ lineId: l.id, [key]: vals[l.id]?.qty || '0' }));
  const set = (lineId: string, p: Partial<{ qty: string; reason: string; code: string; expiry: string; price: string; priceReason: string }>) => setVals({ ...vals, [lineId]: { ...vals[lineId], ...p } });
  const franchise = !!r.franchiseeId;
  // تسجيل سعر الاستلام بعد الخصم: لفرع الامتياز فقط، ومع تفعيله في إعدادات التوريد
  const pricing = receiving && franchise && !!r.receivePrice && r.receivePrice.mode !== 'OFF';
  const priceChanged = (l: SupplyLine) => {
    const p = Number(vals[l.id]?.price);
    return l.unitPrice != null && vals[l.id]?.price !== '' && Math.abs(p * 100 - Number(l.unitPrice)) > 1e-6;
  };

  const steps: { label: string; on: boolean; at: string | null; by: string | null }[] = [
    { label: 'أُرسل', on: true, at: r.submittedAt, by: r.createdBy },
    ...(r.stages.review ? [{ label: 'رُوجع', on: true, at: r.reviewedAt, by: r.reviewedBy }] : []),
    ...(r.stages.approve ? [{ label: 'اعتُمد', on: true, at: r.approvedAt, by: r.approvedBy }] : []),
    { label: r.deliveryMode === 'PICKUP' ? `سُلّم${r.handedTo ? ` لـ ${r.handedTo}` : ''}` : 'صُرف', on: true, at: r.issuedAt, by: r.issuedBy },
    { label: 'استُلم', on: true, at: r.receivedAt, by: r.receivedBy },
  ];

  return (
    <Modal size="wide" title={`طلب توريد ${r.number}`} onClose={onClose}
      footer={<>
        <ErrorBox error={error} />
        {['DRAFT', 'SUBMITTED', 'REVIEWED'].includes(r.status) && can('supply.request') && (
          <button className="btn ghost" disabled={busy} onClick={() => confirm('إلغاء الطلب؟') && act('cancel', {})}>إلغاء الطلب</button>
        )}
        {r.status === 'DRAFT' && can('supply.request') && <button className="btn primary" disabled={busy} onClick={() => act('submit', {})}>إرسال</button>}
        {(editQty || issuing) && <button className="btn" disabled={busy} onClick={() => setRejecting('')}>رفض</button>}
        {w === 'REVIEW' && can('supply.review') && <button className="btn primary" disabled={busy} onClick={() => act('review', { lines: lines('approvedQty') })}>اعتماد الكميات{franchise ? ' والتسعير' : ''}</button>}
        {w === 'APPROVE' && can('supply.approve') && <button className="btn primary" disabled={busy} onClick={() => act('approve', { lines: lines('approvedQty') })}>اعتماد{franchise ? ' أمر البيع' : ''}</button>}
        {issuing && <button className="btn primary" disabled={busy} onClick={() => confirm(franchise ? 'صرف الطلب وإصدار فاتورة التوريد؟' : 'صرف الطلب من المستودع؟') && act('issue', { lines: lines('issuedQty'), handedTo })}>صرف{franchise ? ' وإصدار الفاتورة' : ''}</button>}
        {receiving && (
          <button className="btn primary" disabled={busy} onClick={() => act('receive', {
            lines: r.lines.map((l) => ({
              lineId: l.id, receivedQty: vals[l.id]?.qty || '0', shortReasonCode: vals[l.id]?.code || undefined, shortReason: vals[l.id]?.reason || undefined, expiryDate: vals[l.id]?.expiry || undefined,
              // للخادم: هللة لكل وحدة أساسية
              ...(pricing && priceChanged(l) ? { unitPrice: String(Math.round(Number(vals[l.id].price) * 1e8) / 1e6), priceReason: vals[l.id]?.priceReason || undefined } : {}),
            })),
          })}>تأكيد الاستلام</button>
        )}
      </>}>
      <div className="row-between">
        <div>
          <strong>{r.branchName}</strong> <span className="muted">← من {r.sourceName}</span>
          <div className="muted small">{DELIVERY_MODE[r.deliveryMode]}{franchise ? ' · فرع امتياز: بيع بفاتورة' : ' · تحويل داخلي بالتكلفة'}</div>
        </div>
        <div>
          {r.urgent && <span className="badge b-warn">عاجل</span>} <span className={`badge ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
        </div>
      </div>
      {r.note && <p className="small">ملاحظة: {r.note}</p>}
      {r.rejectReason && <div className="error-box">سبب الرفض: {r.rejectReason}</div>}

      <ol className="steps-inline small">
        {steps.map((s) => <li key={s.label} className={s.at ? 'done' : ''}>{s.label}{s.at && <span className="muted"> · {fmtDate(s.at)}{s.by ? ` · ${s.by}` : ''}</span>}</li>)}
      </ol>

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>الصنف</th><th>المطلوب</th>
              {(r.stages.review || r.stages.approve) && <th>المعتمد</th>}
              <th>المصروف</th>{!receiving && <th>المستلم</th>}
              {franchise && <th>السعر</th>}
              {editable && <th>{qtyHead}</th>}
              {receiving && <><th>سبب النقص</th><th>الصلاحية</th></>}
              {pricing && <th>سعر الاستلام (ر.س / وحدة)</th>}
            </tr>
          </thead>
          <tbody>
            {r.lines.map((l) => {
              const p = (q: string | null) => packLabel(q, l.baseUnit, l.storageUnit, l.storageFactor);
              const v = vals[l.id];
              const short = receiving && v && Number(v.qty) < Number(l.issuedQty ?? 0);
              return (
                <tr key={l.id}>
                  <td>{l.name}</td>
                  <td className="small">{p(l.requestedQty)}{l.suggestedQty && Number(l.suggestedQty) !== Number(l.requestedQty) && <div className="muted">المقترح {p(l.suggestedQty)}</div>}</td>
                  {(r.stages.review || r.stages.approve) && <td className="small">{p(l.approvedQty)}</td>}
                  <td className="small">{p(l.issuedQty)}
                    {(l.issueLots ?? l.pickLots)?.some((x) => x.expiryDate) ? (
                      <div className="muted" title={l.issueLots ? 'الدفعات المصروفة' : 'اصرف بالأقرب انتهاءً'}>
                        {l.issueLots ? 'دفعات: ' : 'اصرف: '}
                        {(l.issueLots ?? l.pickLots)!.map((x) => `${p(x.qty)} ${x.expiryDate ? `ينتهي ${x.expiryDate}` : 'بلا تاريخ'}`).join('، ')}
                      </div>
                    ) : null}
                  </td>
                  {!receiving && <td className="small">{p(l.receivedQty)}{l.shortReason && <div className="neg">{l.shortReason}</div>}
                    {l.receivedUnitPrice && <div className="muted">سعر الاستلام {(Number(l.receivedUnitPrice) / 100).toFixed(4)} / {l.baseUnit}{l.priceReason ? ` · ${l.priceReason}` : ''}</div>}</td>}
                  {franchise && <td className="small">{l.unitPrice ? `${(Number(l.unitPrice) / 100).toFixed(4)} / ${l.baseUnit}` : '—'}{l.lineAmount ? <div>{sar(l.lineAmount)}</div> : null}</td>}
                  {editable && (
                    <td className="nowrap">
                      <input dir="ltr" className="narrow" inputMode="decimal" aria-label={`${qtyHead} ${l.name}`} value={v?.qty ?? ''}
                        onChange={(e) => set(l.id, { qty: e.target.value.replace(/[^\d.]/g, '') })} /> {l.baseUnit}
                    </td>
                  )}
                  {receiving && (
                    <>
                      <td>
                      <select aria-label={`سبب النقص ${l.name}`} disabled={!short} value={short ? v?.code ?? '' : ''} onChange={(e) => set(l.id, { code: e.target.value })}>
                        <option value="">{short ? 'اختر السبب (مطلوب)' : '—'}</option>
                        {reasons.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}
                      </select>
                      {short && v?.code && (
                        <input aria-label={`توضيح سبب النقص ${l.name}`} style={{ marginTop: 4 }} value={v?.reason ?? ''} onChange={(e) => set(l.id, { reason: e.target.value })}
                          placeholder={reasons.find((x) => x.code === v.code)?.requiresNote ? 'اكتب التوضيح (مطلوب)' : 'ملاحظة (اختياري)'} />
                      )}
                    </td>
                      <td><input type="date" aria-label={`صلاحية ${l.name}`} value={v?.expiry ?? ''} onChange={(e) => set(l.id, { expiry: e.target.value })} /></td>
                    </>
                  )}
                  {pricing && (
                    <td className="nowrap">
                      <input dir="ltr" className="narrow" inputMode="decimal" aria-label={`سعر الاستلام ${l.name}`} value={v?.price ?? ''}
                        onChange={(e) => set(l.id, { price: e.target.value.replace(/[^\d.]/g, '') })} />
                      {priceChanged(l) && (
                        <input aria-label={`سبب اختلاف السعر ${l.name}`} placeholder="سبب الخصم (مطلوب)" value={v?.priceReason ?? ''}
                          onChange={(e) => set(l.id, { priceReason: e.target.value })} />
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {issuing && r.deliveryMode === 'PICKUP' && (
        <label>مستلم الفرع (السائق)<input value={handedTo} onChange={(e) => setHandedTo(e.target.value)} /></label>
      )}
      {franchise && r.netAmount > 0 && (
        <div className="totals small">
          {r.invoiceNumber && <div>فاتورة التوريد <code dir="ltr">{r.invoiceNumber}</code></div>}
          <div>قبل الضريبة {sar(r.netAmount)}</div>
          {r.status === 'ISSUED' || r.status === 'RECEIVED' ? <div>الضريبة {sar(r.vatAmount)} · الإجمالي <strong>{sar(r.totalAmount)}</strong></div> : <div className="muted">الضريبة تُحسب عند إصدار الفاتورة</div>}
        </div>
      )}
      {r.costValue > 0 && <p className="muted small">تكلفة المصروف من المستودع: {sar(r.costValue)}</p>}
      {franchise && r.invoiceNumber && <EInvoices requestId={r.id} refreshKey={`${r.status}-${(r.creditNotes ?? []).map((n) => n.status).join('')}`} />}
      {franchise && r.invoiceNumber && (
        <CreditNotes r={r} can={can} onChanged={async () => { fill(await api<SupplyRequest>(`/admin/supply/requests/${id}`)); onChanged(); }} />
      )}

      {rejecting !== null && (
        <div className="fields">
          <label>سبب الرفض<input autoFocus value={rejecting} onChange={(e) => setRejecting(e.target.value)} /></label>
          <div className="row-inline">
            <button className="btn" onClick={() => setRejecting(null)}>تراجع</button>
            <button className="btn danger" disabled={busy || rejecting.trim().length < 2} onClick={() => act('reject', { reason: rejecting })}>تأكيد الرفض</button>
          </div>
        </div>
      )}
    </Modal>
  );
}


const SOURCE: Record<string, string> = { SHORTAGE: 'نقص في الاستلام', MANUAL: 'تخفيض سعر / تسوية', PRICE: 'خصم سعر عند الاستلام' };

interface EDoc { id: string; type: 'INVOICE' | 'CREDIT_NOTE'; number: string; status: string; createdAt: string }

/** المستندات الإلكترونية المصدّقة من هيئة الزكاة للطلب (الفاتورة وإشعاراتها): تنزيل النسخة المختومة */
function EInvoices({ requestId, refreshKey }: { requestId: string; refreshKey: string }) {
  const [docs, setDocs] = useState<EDoc[]>([]);
  useEffect(() => {
    // بدون صلاحية الفوترة الإلكترونية أو خارج الربط المباشر: لا قائمة، ولا خطأ
    api<EDoc[]>(`/admin/zatca/supply-documents?requestId=${requestId}`).then(setDocs).catch(() => setDocs([]));
  }, [requestId, refreshKey]);
  if (!docs.length) return null;
  async function download(d: EDoc) {
    const res = await fetch(`${API_ORIGIN}/api/v1/admin/zatca/supply-documents/${d.id}/xml`, { headers: { Authorization: `Bearer ${getToken()}` } });
    const url = URL.createObjectURL(await res.blob());
    Object.assign(document.createElement('a'), { href: url, download: `${d.number}.xml` }).click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="totals small">
      <strong>الفوترة الإلكترونية (مصدّقة من هيئة الزكاة)</strong>
      {docs.map((d) => (
        <div key={d.id}>
          {d.type === 'INVOICE' ? 'فاتورة ضريبية' : 'إشعار دائن'} <code dir="ltr">{d.number}</code>{' '}
          <span className="ok-text">{d.status === 'CLEARED' ? '✔ مصدّقة' : '✔ مصدّقة (بملاحظات)'}</span>{' '}
          <button className="btn small" onClick={() => download(d)}>تنزيل XML</button>
        </div>
      ))}
    </div>
  );
}

/** الإشعارات الدائنة على فاتورة التوريد: ما خُصم أو ينتظر، وإشعار يدوي جديد */
function CreditNotes({ r, can, onChanged }: { r: SupplyRequest; can: (p: string) => boolean; onChanged: () => Promise<void> }) {
  const notes = r.creditNotes ?? [];
  const [form, setForm] = useState<{ reason: string; amounts: Record<string, string> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const live = notes.filter((n) => n.status !== 'REJECTED');
  const credited = notes.filter((n) => n.status === 'APPROVED').reduce((s, n) => s + n.totalAmount, 0);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null);
    try { await fn(); await onChanged(); setForm(null); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const decide = (id: string, approve: boolean) => {
    const note = approve ? undefined : prompt('سبب الرفض') ?? '';
    if (!approve && !note?.trim()) return;
    run(() => post(`/admin/supply/credit-notes/${id}/decide`, { approve, note }));
  };

  return (
    <div className="mt">
      <div className="row-between">
        <h3 style={{ margin: 0 }}>الإشعارات الدائنة</h3>
        {(can('supply.approve') || can('supply.review')) && !form && (
          <button className="btn small" onClick={() => { setError(null); setForm({ reason: '', amounts: {} }); }}>+ إشعار دائن (تخفيض سعر)</button>
        )}
      </div>
      {notes.length ? (
        <table>
          <thead><tr><th>الرقم</th><th>السبب</th><th>قبل الضريبة</th><th>الإجمالي</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            {notes.map((n) => (
              <tr key={n.id}>
                <td dir="ltr"><code>{n.number}</code></td>
                <td className="small">{SOURCE[n.source]}<div className="muted">{n.reason}</div>{n.decisionNote && <div className="neg">{n.decisionNote}</div>}</td>
                <td>{sar(n.netAmount)}</td>
                <td>{sar(n.totalAmount)}</td>
                <td><span className={`badge ${CREDIT_STATUS[n.status].cls}`}>{CREDIT_STATUS[n.status].label}</span></td>
                <td className="nowrap">
                  {n.status === 'PENDING' && can('supply.approve') && (
                    <>
                      <button className="btn small primary" disabled={busy} onClick={() => decide(n.id, true)}>اعتماد</button>{' '}
                      <button className="btn small" disabled={busy} onClick={() => decide(n.id, false)}>رفض</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="muted small">لا إشعارات على هذه الفاتورة.</p>}
      {credited > 0 && <p className="small">صافي الفاتورة بعد الإشعارات المعتمدة: <strong>{sar(r.totalAmount - credited)}</strong></p>}

      {form && (
        <div className="fields card">
          <p className="muted small">يُخصم المبلغ (قبل الضريبة) من الفاتورة ومن ذمة شركة الامتياز، وينخفض به متوسط تكلفة الصنف في الفرع. يمر باعتماد المالية حسب الإعداد.</p>
          <label>السبب<input value={form.reason} placeholder="خصم متفق عليه، تسعير خاطئ…" onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
          <table>
            <thead><tr><th>الصنف</th><th>قيمة السطر</th><th>خُصم سابقًا</th><th>الخصم الآن (ر.س)</th></tr></thead>
            <tbody>
              {r.lines.filter((l) => l.lineAmount > 0).map((l) => {
                const used = live.flatMap((n) => n.lines ?? []).filter((x) => x.lineId === l.id).reduce((s, x) => s + x.netAmount, 0);
                return (
                  <tr key={l.id}>
                    <td>{l.name}</td>
                    <td>{sar(l.lineAmount)}</td>
                    <td className="muted">{used ? sar(used) : '—'}</td>
                    <td><input dir="ltr" className="narrow" inputMode="decimal" aria-label={`خصم ${l.name}`} value={form.amounts[l.id] ?? ''}
                      onChange={(e) => setForm({ ...form, amounts: { ...form.amounts, [l.id]: e.target.value.replace(/[^\d.]/g, '') } })} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <ErrorBox error={error} />
          <div className="row-inline">
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy || form.reason.trim().length < 2} onClick={() => run(() => post(`/admin/supply/requests/${r.id}/credit-notes`, {
              reason: form.reason,
              lines: Object.entries(form.amounts).map(([lineId, v]) => ({ lineId, amount: Math.round((Number(v) || 0) * 100) })).filter((x) => x.amount > 0),
            }))}>إصدار الإشعار</button>
          </div>
        </div>
      )}
      {!form && <ErrorBox error={error} />}
    </div>
  );
}

/** إشعارات دائنة بانتظار اعتماد المالية (من نقص الاستلام أو التخفيض اليدوي) */
function PendingCredits({ onOpen }: { onOpen: (requestId: string) => void }) {
  const [rows, setRows] = useState<CreditNote[]>([]);
  useEffect(() => { api<CreditNote[]>('/admin/supply/credit-notes?status=PENDING').then(setRows).catch(() => setRows([])); }, []);
  if (!rows.length) return null;
  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>إشعارات دائنة بانتظار الاعتماد ({rows.length})</h3>
      <table>
        <thead><tr><th>الإشعار</th><th>الفرع</th><th>الفاتورة</th><th>السبب</th><th>الإجمالي</th></tr></thead>
        <tbody>
          {rows.map((n) => (
            <tr key={n.id} className="clickable" onClick={() => n.requestId && onOpen(n.requestId)}>
              <td dir="ltr"><code>{n.number}</code></td>
              <td>{n.branchName}</td>
              <td dir="ltr" className="small">{n.request?.invoiceNumber}</td>
              <td className="small">{SOURCE[n.source]}<div className="muted">{n.reason}</div></td>
              <td>{sar(n.totalAmount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
