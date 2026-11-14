'use client';

import { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { ErrorBox, Modal } from './Shell';
import { Branch, post, sar } from '../lib/api';
import { InvItem, PurchaseInvoice, Supplier, sarToHalalas } from '../lib/inventory';

/**
 * استيراد فواتير المشتريات من Excel:
 * كل سطر = سطر صنف، والأسطر التي لها نفس (المورد + رقم فاتورة المورد) تُجمع في فاتورة واحدة.
 * تُحفظ كمسودات (أو تُرحّل مباشرة)، وتُتخطى الفواتير المستوردة سابقًا.
 */

const COLS = [
  { key: 'invoiceNo', header: 'رقم فاتورة المورد', required: true, width: 18, note: 'الأسطر بنفس الرقم والمورد = فاتورة واحدة' },
  { key: 'supplier', header: 'المورد', required: true, width: 24, note: 'الاسم أو الرقم الضريبي كما في النظام' },
  { key: 'branch', header: 'الفرع المستلم', required: true, width: 18, note: 'اسم الفرع' },
  { key: 'date', header: 'التاريخ', required: true, width: 13, note: 'YYYY-MM-DD' },
  { key: 'item', header: 'الصنف', required: true, width: 26, note: 'الاسم أو SKU' },
  { key: 'unit', header: 'الوحدة', required: false, width: 12, note: 'وحدة الشراء أو الأساسية؛ فارغ = وحدة الشراء' },
  { key: 'quantity', header: 'الكمية', required: true, width: 10, note: '' },
  { key: 'price', header: 'سعر الوحدة قبل الضريبة', required: true, width: 14, note: 'ر.س' },
  { key: 'lineDiscount', header: 'خصم السطر', required: false, width: 11, note: 'ر.س' },
  { key: 'vat', header: 'الضريبة %', required: false, width: 10, note: '15 أو 0؛ فارغ = 15' },
  { key: 'discount', header: 'خصم الفاتورة', required: false, width: 12, note: 'ر.س — يُكتب في أول سطر من الفاتورة' },
  { key: 'charges', header: 'مصاريف إضافية', required: false, width: 12, note: 'ر.س — شحن/تحميل، أول سطر' },
  { key: 'chargesVat', header: 'ضريبة المصاريف', required: false, width: 12, note: 'ر.س — أول سطر' },
  { key: 'notes', header: 'ملاحظات', required: false, width: 22, note: '' },
] as const;
type Key = (typeof COLS)[number]['key'];

interface Line { row: number; itemId: string; itemName: string; unit: 'BASE' | 'PURCHASE'; unitLabel: string; quantity: string; price: string; lineDiscount: number; taxRateBp: number }
interface Inv {
  key: string; invoiceNo: string; supplierId: string; supplierName: string; branchId: string; branchName: string; date: string;
  discount: number; charges: number; chargesVat: number; notes: string; lines: Line[]; errors: string[]; duplicate: boolean;
  status?: 'ok' | 'fail'; message?: string;
}

const norm = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ');
const lc = (s: string) => s.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
const hal = (s: string) => Math.round(Number(sarToHalalas(s || '0')));

function toDate(v: unknown): string | null {
  if (v instanceof Date && !isNaN(v.getTime())) {
    // التاريخ من Excel بالتوقيت المحلي
    return new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }
  const s = norm(v);
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}
const numText = (v: unknown) => norm(v).replace(/,/g, '').replace(/[^\d.-]/g, '');

export default function PurchaseImport({ items, suppliers, branches, existing, canPost, onClose, onDone }: {
  items: InvItem[]; suppliers: Supplier[]; branches: Branch[]; existing: PurchaseInvoice[]; canPost: boolean;
  onClose: () => void; onDone: () => void;
}) {
  const [invoices, setInvoices] = useState<Inv[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const findItem = (s: string) => {
    const t = lc(s);
    return items.find((i) => (i.sku && lc(i.sku) === t) || lc(i.name) === t);
  };
  const findSupplier = (s: string) => {
    const t = lc(s);
    return suppliers.find((x) => lc(x.name) === t || (x.vatNumber && x.vatNumber === s));
  };
  const findBranch = (s: string) => branches.find((b) => lc(b.name) === lc(s));

  async function template() {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('فواتير المشتريات', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 2 }] });
    ws.columns = COLS.map((c) => ({ width: c.width }));
    const hr = ws.getRow(1);
    COLS.forEach((c, i) => {
      const cell = hr.getCell(i + 1);
      cell.value = c.header + (c.required ? ' *' : '');
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c.required ? 'FF1C5CAB' : 'FF5B6474' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      const n = ws.getRow(2).getCell(i + 1);
      n.value = c.note;
      n.font = { italic: true, size: 9, color: { argb: 'FF5B6474' } };
      n.alignment = { wrapText: true, vertical: 'top' };
      n.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F5F9' } };
    });
    hr.height = 30;
    ws.getRow(2).height = 32;
    const raw = items.filter((i) => i.isActive && i.type !== 'PREPARED');
    const s = suppliers.find((x) => x.isActive) ?? suppliers[0];
    const b = branches[0];
    const today = new Date().toISOString().slice(0, 10);
    const ex = (it: InvItem | undefined, q: number, p: number, first: boolean) => [
      'INV-1001', s?.name ?? 'اسم المورد', b?.name ?? 'اسم الفرع', today, it?.name ?? 'اسم الصنف', it?.purchaseUnit ?? it?.baseUnit ?? '',
      q, p, '', 15, first ? 0 : '', first ? 25 : '', first ? 3.75 : '', '',
    ];
    ws.addRow(ex(raw[0], 2, 120, true));
    ws.addRow(ex(raw[1] ?? raw[0], 5, 18.5, false));
    ws.getColumn(4).numFmt = '@';
    // قائمة منسدلة للضريبة
    for (let r = 3; r <= 1000; r++) ws.getCell(r, 10).dataValidation = { type: 'list', allowBlank: true, formulae: ['"15,0"'] };
    // ورقة مرجعية بالأسماء المعتمدة في النظام
    const ref = wb.addWorksheet('الأسماء في النظام', { views: [{ rightToLeft: true }] });
    ref.columns = [{ header: 'الموردون', width: 28 }, { header: 'الفروع', width: 20 }, { header: 'الأصناف', width: 28 }, { header: 'SKU', width: 14 }, { header: 'وحدة الشراء', width: 14 }, { header: 'الوحدة الأساسية', width: 14 }];
    ref.getRow(1).font = { bold: true };
    const max = Math.max(suppliers.length, branches.length, raw.length);
    for (let i = 0; i < max; i++) {
      ref.addRow([suppliers[i]?.name ?? '', branches[i]?.name ?? '', raw[i]?.name ?? '', raw[i]?.sku ?? '', raw[i]?.purchaseUnit ?? '', raw[i]?.baseUnit ?? '']);
    }
    const buf = await wb.xlsx.writeBuffer();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    a.download = 'قالب_استيراد_فواتير_المشتريات.xlsx';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function read(file: File) {
    setError(null);
    setDone(false);
    setFileName(file.name);
    try {
      const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: '' });
      const headerIdx = rows.findIndex((r) => r.some((c) => norm(c).replace(' *', '') === COLS[0].header));
      if (headerIdx < 0) throw new Error(`لم أجد عمود "${COLS[0].header}" — استخدم القالب`);
      const head = rows[headerIdx].map((c) => norm(c).replace(/\s*\*$/, ''));
      const idx = Object.fromEntries(COLS.map((c) => [c.key, head.indexOf(c.header)])) as Record<Key, number>;
      const missing = COLS.filter((c) => c.required && idx[c.key] < 0).map((c) => c.header);
      if (missing.length) throw new Error(`أعمدة ناقصة: ${missing.join('، ')}`);

      const map = new Map<string, Inv>();
      rows.slice(headerIdx + 1).forEach((r, i) => {
        const get = (k: Key) => (idx[k] >= 0 ? r[idx[k]] : '');
        const rowNo = headerIdx + i + 2;
        const invoiceNo = norm(get('invoiceNo'));
        const itemText = norm(get('item'));
        // سطر الملاحظات في القالب أو صف فارغ
        if (!invoiceNo && !itemText) return;
        if (invoiceNo === COLS[0].note) return;
        const supText = norm(get('supplier'));
        const sup = findSupplier(supText);
        const key = `${sup?.id ?? supText}|${invoiceNo}`;
        let inv = map.get(key);
        if (!inv) {
          const br = findBranch(norm(get('branch')));
          const date = toDate(get('date'));
          inv = {
            key, invoiceNo, supplierId: sup?.id ?? '', supplierName: sup?.name ?? supText, branchId: br?.id ?? '', branchName: br?.name ?? norm(get('branch')),
            date: date ?? '', discount: hal(numText(get('discount'))), charges: hal(numText(get('charges'))), chargesVat: hal(numText(get('chargesVat'))),
            notes: norm(get('notes')), lines: [], errors: [],
            duplicate: !!sup && existing.some((e) => e.supplierId === sup.id && (e.supplierInvoiceNo ?? '').trim() === invoiceNo),
          };
          if (!invoiceNo) inv.errors.push(`سطر ${rowNo}: رقم فاتورة المورد فارغ`);
          if (!sup) inv.errors.push(`المورد "${supText}" غير موجود`);
          else if (!sup.isActive) inv.errors.push(`المورد "${sup.name}" موقوف`);
          if (!br) inv.errors.push(`الفرع "${norm(get('branch'))}" غير موجود`);
          if (!date) inv.errors.push(`سطر ${rowNo}: تاريخ غير صالح "${norm(get('date'))}"`);
          map.set(key, inv);
        }
        const it = findItem(itemText);
        const unitText = norm(get('unit'));
        const qty = numText(get('quantity'));
        const price = numText(get('price'));
        const vatText = numText(get('vat'));
        const rate = vatText === '' ? 15 : Number(vatText) <= 1 && Number(vatText) > 0 ? Number(vatText) * 100 : Number(vatText);
        let unit: 'BASE' | 'PURCHASE' = it?.purchaseUnit ? 'PURCHASE' : 'BASE';
        if (it && unitText) {
          if (it.purchaseUnit && lc(unitText) === lc(it.purchaseUnit)) unit = 'PURCHASE';
          else if (lc(unitText) === lc(it.baseUnit)) unit = 'BASE';
          else inv.errors.push(`سطر ${rowNo}: الوحدة "${unitText}" لا تطابق وحدات "${it.name}" (${[it.purchaseUnit, it.baseUnit].filter(Boolean).join(' أو ')})`);
        }
        if (!it) inv.errors.push(`سطر ${rowNo}: الصنف "${itemText}" غير موجود`);
        else if (it.type === 'PREPARED') inv.errors.push(`سطر ${rowNo}: "${it.name}" صنف مُحضّر لا يُشترى`);
        if (!(Number(qty) > 0)) inv.errors.push(`سطر ${rowNo}: كمية غير صالحة`);
        if (price === '' || Number(price) < 0) inv.errors.push(`سطر ${rowNo}: سعر غير صالح`);
        if (rate !== 15 && rate !== 0) inv.errors.push(`سطر ${rowNo}: نسبة الضريبة ${vatText} غير مدعومة (15 أو 0)`);
        inv.lines.push({
          row: rowNo, itemId: it?.id ?? '', itemName: it?.name ?? itemText, unit,
          unitLabel: it ? (unit === 'PURCHASE' ? it.purchaseUnit! : it.baseUnit) : unitText,
          quantity: qty, price, lineDiscount: hal(numText(get('lineDiscount'))), taxRateBp: rate === 0 ? 0 : 1500,
        });
      });
      if (!map.size) throw new Error('الملف لا يحتوي أسطرًا');
      setInvoices([...map.values()]);
    } catch (e) {
      setInvoices(null);
      setError((e as Error).message);
    }
  }

  const total = (inv: Inv) => {
    const nets = inv.lines.map((l) => Math.round(Number(l.quantity || 0) * Number(sarToHalalas(l.price || '0'))) - l.lineDiscount);
    const sub = nets.reduce((a, b) => a + b, 0);
    const vat = inv.lines.reduce((s, l, i) => s + Math.round(((nets[i] - (sub ? (inv.discount * nets[i]) / sub : 0)) * l.taxRateBp) / 10000), 0) + inv.chargesVat;
    return sub - inv.discount + inv.charges + vat;
  };

  const stats = useMemo(() => {
    const list = invoices ?? [];
    const valid = list.filter((i) => !i.errors.length && !i.duplicate);
    return { valid, invalid: list.filter((i) => i.errors.length).length, dup: list.filter((i) => !i.errors.length && i.duplicate).length, total: valid.reduce((s, i) => s + total(i), 0) };
  }, [invoices]);

  async function run(andPost: boolean) {
    if (!invoices) return;
    setBusy(true);
    setError(null);
    const out = [...invoices];
    for (const inv of out) {
      if (inv.errors.length || inv.duplicate || inv.status === 'ok') continue;
      try {
        const saved = await post<PurchaseInvoice>('/admin/inventory/purchase-invoices', {
          supplierId: inv.supplierId, branchId: inv.branchId, supplierInvoiceNo: inv.invoiceNo, date: inv.date,
          notes: inv.notes || `مستورد من ${fileName}`, discount: inv.discount, otherCharges: inv.charges, chargesVat: inv.chargesVat,
          lines: inv.lines.map((l) => ({
            itemId: l.itemId, unit: l.unit, quantity: l.quantity, unitPrice: sarToHalalas(l.price), lineDiscount: l.lineDiscount, taxRateBp: l.taxRateBp,
          })),
        });
        if (andPost) await post(`/admin/inventory/purchase-invoices/${saved.id}/post`, {});
        inv.status = 'ok';
        inv.message = andPost ? `رُحّلت ${saved.number}` : `مسودة ${saved.number}`;
      } catch (e) {
        inv.status = 'fail';
        inv.message = (e as Error).message;
      }
      setInvoices([...out]);
    }
    setBusy(false);
    setDone(true);
    onDone();
  }

  const okCount = invoices?.filter((i) => i.status === 'ok').length ?? 0;

  return (
    <Modal size="wide" title="استيراد فواتير المشتريات من Excel" onClose={onClose}
      footer={<>
        <ErrorBox error={error} />
        <button className="btn" onClick={onClose}>{done ? 'إغلاق' : 'إلغاء'}</button>
        {invoices && !done && (
          <>
            <button className="btn" disabled={busy || !stats.valid.length} onClick={() => run(false)}>حفظ {stats.valid.length} فاتورة كمسودات</button>
            {canPost && (
              <button className="btn primary" disabled={busy || !stats.valid.length}
                onClick={() => confirm(`ترحيل ${stats.valid.length} فاتورة بإجمالي ${sar(stats.total)}؟ ستدخل الأصناف المخزون وتُقيّد على الموردين.`) && run(true)}>
                حفظ وترحيل
              </button>
            )}
          </>
        )}
      </>}>
      <div className="steps">
        <div className="step">
          <strong>1. حمّل القالب</strong>
          <span className="muted small">فيه ورقة بأسماء الموردين والفروع والأصناف كما في النظام</span>
          <button className="btn small" onClick={template}>تحميل القالب</button>
        </div>
        <div className="step">
          <strong>2. ارفع الملف المعبّأ</strong>
          <span className="muted small">سطر لكل صنف؛ الأسطر بنفس رقم الفاتورة والمورد تُجمع</span>
          <label className="btn small">اختيار ملف
            <input type="file" accept=".xlsx,.xls,.csv" hidden onChange={(e) => e.target.files?.[0] && read(e.target.files[0])} />
          </label>
        </div>
        <div className="step">
          <strong>3. راجع ثم احفظ</strong>
          <span className="muted small">الحفظ كمسودات يسمح بالمراجعة قبل الترحيل</span>
        </div>
      </div>

      {invoices && (
        <>
          <section className="kpis">
            <div className="kpi"><div className="kpi-label">فواتير جاهزة</div><div className="kpi-value">{stats.valid.length}</div></div>
            <div className={`kpi ${stats.invalid ? 'warn' : ''}`}><div className="kpi-label">فيها أخطاء</div><div className="kpi-value">{stats.invalid}</div></div>
            <div className="kpi"><div className="kpi-label">مستوردة سابقًا (تُتخطى)</div><div className="kpi-value">{stats.dup}</div></div>
            <div className="kpi"><div className="kpi-label">إجمالي الجاهزة (شامل الضريبة)</div><div className="kpi-value">{sar(stats.total)}</div></div>
          </section>
          {done && <div className={okCount ? 'ok-box mt' : 'error-box mt'}>تم حفظ {okCount} فاتورة. {invoices.some((i) => i.status === 'fail') ? 'بعض الفواتير فشلت — راجع العمود الأخير.' : ''}</div>}
          <div className="table-scroll mt">
            <table>
              <thead><tr><th>رقم فاتورة المورد</th><th>المورد</th><th>الفرع</th><th>التاريخ</th><th>الأسطر</th><th>الإجمالي</th><th>الحالة</th></tr></thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv.key} className={inv.errors.length || inv.status === 'fail' ? 'row-error' : inv.duplicate ? 'dim' : ''}>
                    <td dir="ltr"><code>{inv.invoiceNo}</code></td>
                    <td>{inv.supplierName}</td>
                    <td className="small">{inv.branchName}</td>
                    <td className="small">{inv.date}</td>
                    <td className="small" style={{ whiteSpace: 'normal', minWidth: 260 }}>
                      {inv.lines.map((l) => `${l.itemName} × ${l.quantity} ${l.unitLabel}${l.taxRateBp ? '' : ' (معفى)'}`).join(' · ')}
                    </td>
                    <td>{inv.errors.length ? '—' : sar(total(inv))}</td>
                    <td className="small" style={{ whiteSpace: 'normal', minWidth: 220 }}>
                      {inv.status === 'ok' ? <span className="badge b-ok">✓ {inv.message}</span>
                        : inv.status === 'fail' ? <span className="neg">✘ {inv.message}</span>
                        : inv.errors.length ? <span className="neg">{inv.errors.join(' · ')}</span>
                        : inv.duplicate ? <span className="badge b-wait">مستوردة سابقًا</span>
                        : <span className="badge b-ok">جاهزة</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  );
}
