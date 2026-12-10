'use client';
import { BranchPicker } from '../../../components/SearchSelect';

import { useEffect, useState } from 'react';
import Shell, { ErrorBox } from '../../../components/Shell';
import { api, Branch, downloadFile, sar } from '../../../lib/api';
import { InvItem, qtyLabel, today, unitCostLabel } from '../../../lib/inventory';
import Analytics from './Analytics';

type Tab = 'valuation' | 'analytics' | 'card' | 'trial' | 'journal';
const MOVE: Record<string, string> = {
  OPENING: 'رصيد افتتاحي', PURCHASE: 'شراء', PURCHASE_RETURN: 'مرتجع مشتريات', SALE: 'بيع', SALE_REVERSAL: 'إلغاء بيع',
  PRODUCTION_IN: 'إنتاج', PRODUCTION_OUT: 'استهلاك تصنيع', TRANSFER_OUT: 'تحويل صادر', TRANSFER_IN: 'تحويل وارد',
  COUNT_ADJUST: 'تسوية جرد', WASTE: 'هالك', COST_VARIANCE: 'تسوية تكلفة',
};

interface Valuation { total: number; rows: { itemId: string; item: string; group: string | null; baseUnit: string; branch: string; quantity: string; avgCost: string; value: number; belowReorder: boolean }[] }
interface Card { item: { name: string; baseUnit: string }; movements: { id: string; date: string; type: string; note: string | null; quantity: string; unitCost: string; value: number; qtyAfter: string; valueAfter: number; avgAfter: string | null }[] }
interface Trial { totalDebit: number; totalCredit: number; rows: { account: string; name: string; debit: number; credit: number; balance: number }[] }
interface Journal { total: number; rows: { id: string; date: string; memo: string; lines: { id: string; account: string; name: string; debit: number; credit: number }[] }[] }

export default function InventoryReportsPage() {
  const [tab, setTab] = useState<Tab>('valuation');
  const [branches, setBranches] = useState<Branch[]>([]);
  const [items, setItems] = useState<InvItem[]>([]);
  const [branchId, setBranchId] = useState('');
  const [itemId, setItemId] = useState('');
  const [cat, setCat] = useState('');
  const [from, setFrom] = useState(today().slice(0, 8) + '01');
  const [to, setTo] = useState(today());
  const [page, setPage] = useState(1);
  const [val, setVal] = useState<Valuation | null>(null);
  const [card, setCard] = useState<Card | null>(null);
  const [trial, setTrial] = useState<Trial | null>(null);
  const [jr, setJr] = useState<Journal | null>(null);
  const [error, setError] = useState<string | null>(null);
  // تصدير دفتر اليومية للمحاسب: كل الفروع افتراضيًا (على عكس بقية التبويبات)
  const [xBranch, setXBranch] = useState('');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    Promise.all([api<Branch[]>('/admin/branches'), api<InvItem[]>('/admin/inventory/items')])
      .then(([b, i]) => { setBranches(b); setItems(i); if (b[0]) setBranchId((x) => x || b[0].id); })
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    setError(null);
    const q = (o: Record<string, string>) => new URLSearchParams(Object.fromEntries(Object.entries(o).filter(([, v]) => v)));
    const fail = (e: Error) => setError(e.message);
    if (tab === 'valuation') api<Valuation>(`/admin/inventory/reports/valuation?${q({ branchId })}`).then(setVal).catch(fail);
    if (tab === 'card' && itemId && branchId) api<Card>(`/admin/inventory/reports/item-card?${q({ itemId, branchId, from, to })}`).then(setCard).catch(fail);
    if (tab === 'trial') api<Trial>(`/admin/inventory/reports/trial-balance?${q({ from, to, branchId })}`).then(setTrial).catch(fail);
    if (tab === 'journal') api<Journal>(`/admin/inventory/reports/journal?page=${page}`).then(setJr).catch(fail);
  }, [tab, branchId, itemId, from, to, page]);

  const exportJournal = async () => {
    setError(null);
    setExporting(true);
    try {
      await downloadFile(`/admin/inventory/reports/journal/export?${new URLSearchParams({ from, to, ...(xBranch ? { branchId: xBranch } : {}) })}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const dates = (
    <>
      <label className="inline">من <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="inline">إلى <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
    </>
  );
  const branchSelFor = (value: string, set: (v: string) => void) => (
    <BranchPicker branches={branches} value={value} onChange={set} allLabel="كل الفروع" />
  );
  const branchSel = (allowAll: boolean) => (
    <BranchPicker branches={branches} value={branchId} onChange={(v) => setBranchId(v)} allLabel={allowAll ? 'كل الفروع' : undefined} />
  );

  return (
    <Shell title="تقارير المخزون">
      <div className="tabs">
        {([['valuation', 'تقييم المخزون'], ['analytics', 'تحليلات المخزون'], ['card', 'كرت الصنف'], ['trial', 'ميزان المراجعة'], ['journal', 'دفتر اليومية']] as [Tab, string][]).map(([k, l]) => (
          <button key={k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      <ErrorBox error={error} />

      {tab === 'valuation' && val && (() => {
        const catNames = Array.from(new Set(val.rows.map((r) => r.group ?? ''))).sort((a, b) => (a ? (b ? a.localeCompare(b, 'ar') : -1) : 1));
        const rows = val.rows.filter((r) => !cat || (cat === '—' ? !r.group : r.group === cat));
        const byCat = catNames.map((c) => {
          const rs = val.rows.filter((r) => (r.group ?? '') === c);
          return { name: c || 'بدون تصنيف', items: new Set(rs.map((r) => r.itemId)).size, value: rs.reduce((s, r) => s + r.value, 0), low: rs.filter((r) => r.belowReorder).length };
        }).sort((a, b) => b.value - a.value);
        const shown = rows.reduce((s, r) => s + r.value, 0);
        return (
          <>
            <div className="toolbar">
              {branchSel(true)}
              <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="التصنيف">
                <option value="">كل التصنيفات</option>
                {catNames.map((c) => <option key={c || '—'} value={c || '—'}>{c || 'بدون تصنيف'}</option>)}
              </select>
              <strong>إجمالي قيمة المخزون: {sar(val.total)}</strong>
            </div>
            <section className="grid-2" style={{ marginTop: 0 }}>
              <div className="card">
                <h2>القيمة حسب التصنيف</h2>
                <table>
                  <thead><tr><th>التصنيف</th><th>الأصناف</th><th>تحت حد الطلب</th><th>القيمة</th><th>النسبة</th></tr></thead>
                  <tbody>
                    {byCat.map((c) => (
                      <tr key={c.name} style={{ cursor: 'pointer' }} onClick={() => setCat(c.name === 'بدون تصنيف' ? '—' : c.name)}>
                        <td><strong>{c.name}</strong></td><td>{c.items}</td>
                        <td>{c.low ? <span className="badge b-warn">{c.low}</span> : '—'}</td>
                        <td>{sar(c.value)}</td><td className="muted">{val.total ? `${((c.value / val.total) * 100).toFixed(1)}%` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr><td>الإجمالي</td><td>{new Set(val.rows.map((r) => r.itemId)).size}</td><td /><td>{sar(val.total)}</td><td /></tr></tfoot>
                </table>
              </div>
            </section>
            <div className="card mt">
              <div className="card-head"><h2>تفاصيل الأصناف{cat ? ` — ${cat === '—' ? 'بدون تصنيف' : cat}` : ''}</h2><span className="muted small">{rows.length} سطر · {sar(shown)}</span></div>
              <table>
                <thead><tr><th>الصنف</th><th>التصنيف</th><th>الفرع</th><th>الكمية</th><th>متوسط التكلفة</th><th>القيمة</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.itemId + r.branch}>
                      <td>{r.item}{r.belowReorder && <span className="badge b-warn">تحت حد الطلب</span>}</td>
                      <td className="small">{r.group ?? '—'}</td>
                      <td className="small">{r.branch}</td>
                      <td className={Number(r.quantity) < 0 ? 'neg' : ''}>{qtyLabel(r.quantity, r.baseUnit)}</td>
                      <td className="small">{unitCostLabel(r.avgCost, r.baseUnit)}</td>
                      <td>{sar(r.value)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot><tr><td>الإجمالي</td><td /><td /><td /><td /><td>{sar(shown)}</td></tr></tfoot>
              </table>
            </div>
          </>
        );
      })()}

      {tab === 'analytics' && <Analytics branches={branches} from={from} to={to} dates={dates} setError={setError} />}

      {tab === 'card' && (
        <>
          <div className="toolbar">
            <select value={itemId} onChange={(e) => setItemId(e.target.value)}>
              <option value="">— اختر الصنف —</option>
              {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
            {branchSel(false)}{dates}
          </div>
          {card && itemId && (
            <div className="card">
              <table>
                <thead><tr><th>التاريخ</th><th>الحركة</th><th>الكمية</th><th>تكلفة الوحدة</th><th>القيمة</th><th>الرصيد</th><th>قيمة الرصيد</th><th>المتوسط بعدها</th></tr></thead>
                <tbody>
                  {card.movements.map((m) => (
                    <tr key={m.id}>
                      <td className="small">{new Date(m.date).toLocaleString('en-GB')}</td>
                      <td>{MOVE[m.type] ?? m.type}{m.note && <div className="muted small">{m.note}</div>}</td>
                      <td className={Number(m.quantity) < 0 ? 'neg' : 'pos'}>{Number(m.quantity) > 0 ? '+' : ''}{qtyLabel(m.quantity, card.item.baseUnit)}</td>
                      <td className="small">{unitCostLabel(m.unitCost, card.item.baseUnit)}</td>
                      <td>{sar(m.value)}</td>
                      <td>{qtyLabel(m.qtyAfter, card.item.baseUnit)}</td>
                      <td>{sar(m.valueAfter)}</td>
                      <td className="small">{m.avgAfter ? unitCostLabel(m.avgAfter, card.item.baseUnit) : '—'}</td>
                    </tr>
                  ))}
                  {!card.movements.length && <tr><td colSpan={8} className="muted">لا توجد حركات في الفترة</td></tr>}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {tab === 'trial' && (
        <>
          <div className="toolbar">{branchSel(true)}{dates}</div>
          {trial && (
            <div className="card">
              <table>
                <thead><tr><th>الحساب</th><th>مدين</th><th>دائن</th><th>الرصيد</th></tr></thead>
                <tbody>
                  {trial.rows.map((r) => (
                    <tr key={r.account}>
                      <td><code>{r.account}</code> {r.name}</td>
                      <td>{sar(r.debit)}</td><td>{sar(r.credit)}</td>
                      <td>{r.balance >= 0 ? `${sar(r.balance)} مدين` : `${sar(-r.balance)} دائن`}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td><strong>الإجمالي</strong></td><td><strong>{sar(trial.totalDebit)}</strong></td><td><strong>{sar(trial.totalCredit)}</strong></td>
                    <td>
                      {trial.totalDebit === trial.totalCredit
                        ? <span className="badge b-ok">متوازن</span>
                        : branchId
                          ? <span className="badge b-warn" title="قيود التحويل بين الفروع وقيود الموردين بلا فرع تظهر في طرف واحد عند تصفية فرع">فرق تحويلات بين الفروع: {sar(Math.abs(trial.totalDebit - trial.totalCredit))}</span>
                          : <span className="badge b-err">غير متوازن</span>}
                    </td>
                  </tr>
                </tfoot>
              </table>
              {branchId && trial.totalDebit !== trial.totalCredit && (
                <p className="muted small">عند تصفية فرع واحد قد يختلف المدين عن الدائن بسبب قيود التحويل بين الفروع وقيود بلا فرع (مثل سداد الموردين). الفحص الحقيقي للتوازن يكون على «كل الفروع».</p>
              )}
              <p className="muted small">يشمل قيود المخزون والمشتريات والموردين وتكلفة المبيعات. قيود الإيرادات تُضاف مع وحدة المحاسبة.</p>
            </div>
          )}
        </>
      )}

      {tab === 'journal' && jr && (
        <>
          <div className="toolbar">
            {branchSelFor(xBranch, setXBranch)}
            {dates}
            <button className="btn" disabled={exporting} onClick={exportJournal}>{exporting ? 'جارٍ التصدير…' : 'تصدير CSV للمحاسب'}</button>
          </div>
          <p className="muted small">الملف للفترة المحددة (حتى سنة): سطر لكل بند قيد بمدين ودائن بالريال، وقيود المخزون والمشتريات والموردين وتكلفة المبيعات فقط؛ قيود الإيرادات غير مشمولة بعد.</p>
          {jr.rows.map((e) => (
            <div key={e.id} className="card mt">
              <div className="card-head"><strong>{e.memo}</strong><span className="muted small">{e.date.slice(0, 10)}</span></div>
              <table>
                <tbody>
                  {e.lines.map((l) => (
                    <tr key={l.id}><td><code>{l.account}</code> {l.name}</td><td>{l.debit ? sar(l.debit) : ''}</td><td>{l.credit ? sar(l.credit) : ''}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
          {jr.total > 50 && (
            <div className="pager">
              <button className="btn small" disabled={page === 1} onClick={() => setPage(page - 1)}>الأحدث</button>
              <span className="small">صفحة {page} من {Math.ceil(jr.total / 50)}</span>
              <button className="btn small" disabled={page * 50 >= jr.total} onClick={() => setPage(page + 1)}>الأقدم</button>
            </div>
          )}
          {!jr.rows.length && <p className="muted">لا توجد قيود بعد</p>}
        </>
      )}
    </Shell>
  );
}
