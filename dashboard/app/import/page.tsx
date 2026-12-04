'use client';

import { useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import Shell, { ErrorBox } from '../../components/Shell';
import { loadPermissions, post } from '../../lib/api';
import { IMPORTS, ImportDef } from '../../lib/importDefs';

interface Result {
  created: number;
  updated: number;
  errors: { row: number; message: string }[];
}

type Row = Record<string, string>;

/** نموذج Excel: ورقة البيانات بعناوين عربية ومثالين، وورقة تعليمات */
function downloadTemplate(def: ImportDef, permissions: Record<string, string>) {
  const wb = XLSX.utils.book_new();
  const header = def.columns.map((c) => c.header + (c.required ? ' *' : ''));
  const data = XLSX.utils.aoa_to_sheet([
    header,
    def.columns.map((c) => c.example),
    def.columns.map((c) => c.example2 ?? ''),
  ]);
  data['!cols'] = def.columns.map((c) => ({ wch: Math.max(14, c.header.length + 4, String(c.example).length + 2) }));
  // أعمدة PIN و SKU والرمز البريدي كنص حتى لا تضيع الأصفار في البداية
  def.columns.forEach((c, i) => {
    if (!['pin', 'sku', 'postalCode', 'buildingNumber', 'vatNumber', 'phone'].includes(c.key)) return;
    for (let r = 1; r <= 500; r++) {
      const ref = XLSX.utils.encode_cell({ r, c: i });
      const cell = data[ref] ?? { t: 's', v: '' };
      cell.t = 's';
      cell.v = String(cell.v ?? '');
      cell.z = '@';
      data[ref] = cell;
    }
    data['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 500, c: def.columns.length - 1 } });
  });
  XLSX.utils.book_append_sheet(wb, data, 'البيانات');

  const help = XLSX.utils.aoa_to_sheet([
    ['العمود', 'إلزامي', 'شرح'],
    ...def.columns.map((c) => [c.header, c.required ? 'نعم' : '', c.hint]),
    [],
    ['ملاحظات', '', def.description],
    ['', '', 'احذف سطري المثال قبل الاستيراد، أو عدّلهما ببياناتك.'],
    ['', '', 'لا تغيّر أسماء الأعمدة في السطر الأول.'],
  ]);
  help['!cols'] = [{ wch: 22 }, { wch: 8 }, { wch: 70 }];
  XLSX.utils.book_append_sheet(wb, help, 'تعليمات');

  if (def.entity === 'roles') {
    const p = XLSX.utils.aoa_to_sheet([['الصلاحية (اكتبها كما هي)', 'المفتاح'], ['الكل', '*'], ...Object.entries(permissions).map(([k, v]) => [v, k])]);
    p['!cols'] = [{ wch: 40 }, { wch: 20 }];
    XLSX.utils.book_append_sheet(wb, p, 'الصلاحيات');
  }
  wb.Workbook = { Views: [{ RTL: true }] };
  XLSX.writeFile(wb, `نموذج-${def.title}.xlsx`);
}

/** قراءة ملف Excel/CSV وتحويل العناوين العربية إلى مفاتيح */
async function readFile(file: File, def: ImportDef): Promise<{ rows: Row[]; unknown: string[]; missing: string[] }> {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheet = wb.Sheets['البيانات'] ?? wb.Sheets[wb.SheetNames[0]];
  // التواريخ بصيغة ثابتة يفهمها الخادم (مهما كان تنسيق الخلية في Excel)
  const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: false, dateNF: 'yyyy-mm-dd hh:mm' });
  const norm = (h: string) => h.replace('*', '').trim();
  const byHeader = new Map(def.columns.flatMap((c) => [[c.header, c.key] as const, ...(c.aliases ?? []).map((a) => [a, c.key] as const)]));
  // العناوين من السطر الأول نفسه (ملف عناوين فقط يُعرف كملف بلا بيانات لا كأعمدة ناقصة)
  const headerRow = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: false })[0] ?? [];
  const headers = headerRow.map((h) => String(h ?? '')).filter((h) => h !== '');
  const unknown = headers.filter((h) => !byHeader.has(norm(h)) && !h.startsWith('__EMPTY'));
  const missing = def.columns.filter((c) => c.required && !headers.some((h) => norm(h) === c.header || (c.aliases ?? []).includes(norm(h)))).map((c) => c.header);
  const rows = raw
    .map((r) => {
      const out: Row = {};
      for (const [h, v] of Object.entries(r)) {
        const key = byHeader.get(norm(h));
        // عمودان لنفس الحقل (اسمنا واسم فودكس): الأول غير الفارغ
        if (key && !out[key]) out[key] = String(v ?? '').trim();
      }
      return out;
    })
    .filter((r) => Object.values(r).some((v) => v !== ''));
  return { rows, unknown, missing };
}

export default function ImportPage() {
  const [active, setActive] = useState(IMPORTS[0]);
  const [permissions, setPermissions] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<Row[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  // ملف بلا أصناف: هل أسعار النظام السابق شاملة الضريبة؟ (الغالب في السعودية)
  const [taxInclusive, setTaxInclusive] = useState(true);

  useEffect(() => {
    loadPermissions().then((p) => setPermissions(p.labels)).catch(() => undefined);
  }, []);

  const select = (def: ImportDef) => {
    setActive(def);
    setRows(null);
    setResult(null);
    setError(null);
    setWarning(null);
    setFileName('');
  };

  async function onFile(file: File | undefined) {
    if (!file) return;
    setResult(null);
    setError(null);
    setWarning(null);
    setFileName(file.name);
    try {
      const { rows, unknown, missing } = await readFile(file, active);
      if (missing.length) {
        setRows(null);
        return setError(`أعمدة إلزامية غير موجودة: ${missing.join('، ')} — استخدم النموذج نفسه`);
      }
      if (unknown.length) setWarning(`أعمدة غير معروفة سيتم تجاهلها: ${unknown.join('، ')}`);
      if (!rows.length) return setError('الملف لا يحتوي بيانات');
      setRows(rows);
    } catch (e) {
      setError(`تعذّرت قراءة الملف: ${(e as Error).message}`);
    }
  }

  async function runImport() {
    if (!rows) return;
    setBusy(true);
    setError(null);
    try {
      if (active.entity !== 'sales') {
        setResult(await post<Result>(`/admin/import/${active.entity}`, { rows }));
      } else {
        // ملف مبيعات كبير: دفعات حتى 3000 سطر لا تقسم الفاتورة، والنتائج تُجمع بأرقام أسطر الملف
        const total: Result = { created: 0, updated: 0, errors: [] };
        let start = 0;
        while (start < rows.length) {
          let end = Math.min(start + 3000, rows.length);
          const keyOf = (r: Row) => `${r.branch}|${r.invoice}`;
          while (end < rows.length && end > start + 1 && keyOf(rows[end]) === keyOf(rows[end - 1])) end--;
          setProgress(`${end.toLocaleString('en-US')} من ${rows.length.toLocaleString('en-US')} سطر`);
          const r = await post<Result>(`/admin/import/sales?taxInclusive=${taxInclusive ? 1 : 0}`, { rows: rows.slice(start, end) });
          total.created += r.created;
          total.updated += r.updated;
          total.errors.push(...r.errors.map((e) => ({ ...e, row: e.row + start })));
          start = end;
        }
        setProgress(null);
        setResult(total);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const missingRequired = (r: Row) => active.columns.filter((c) => c.required && !r[c.key]).map((c) => c.header);

  return (
    <Shell title="استيراد البيانات">
      <p className="muted">
        الترتيب المقترح: الفروع ← التصنيفات ← الإضافات ← المنتجات ← أصناف المخزون ← الموردون ← الأدوار ← الموظفون.
        نزّل النموذج، عبّئه في Excel، ثم ارفعه هنا. يمكن إعادة الاستيراد لتحديث البيانات دون تكرار.
      </p>

      <div className="tabs">
        {IMPORTS.map((d) => (
          <button key={d.entity} className={`tab ${d.entity === active.entity ? 'on' : ''}`} onClick={() => select(d)}>
            <span className="tab-n">{d.order}</span> {d.title}
          </button>
        ))}
      </div>

      <div className="card">
        <h2>استيراد {active.title}</h2>
        <p className="muted small">{active.description}</p>
        <div className="steps">
          <div className="step">
            <strong>1. نزّل النموذج</strong>
            <button className="btn" onClick={() => downloadTemplate(active, permissions)}>⬇ نموذج {active.title} (Excel)</button>
          </div>
          <div className="step">
            <strong>2. ارفع الملف بعد تعبئته</strong>
            <label className="btn">
              ⬆ اختيار ملف
              <input type="file" hidden accept=".xlsx,.xls,.csv"
                onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            {fileName && <span className="muted small">{fileName}</span>}
          </div>
        </div>

        <ErrorBox error={error} />
        {warning && <div className="warn-box">{warning}</div>}

        {rows && !result && (
          <>
            <div className="preview-head">
              <strong>معاينة: {rows.length} صف</strong>
              {active.entity === 'sales' && (
                <label className="check"><input type="checkbox" checked={taxInclusive} onChange={(e) => setTaxInclusive(e.target.checked)} /> أسعار النظام السابق شاملة الضريبة (لملف بلا أصناف)</label>
              )}
              <button className="btn primary" disabled={busy} onClick={runImport}>
                {busy ? (progress ? `جارٍ الاستيراد… ${progress}` : 'جارٍ الاستيراد…') : `استيراد ${rows.length} صف`}
              </button>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr><th>السطر</th>{active.columns.map((c) => <th key={c.key}>{c.header}</th>)}</tr>
                </thead>
                <tbody>
                  {rows.slice(0, 100).map((r, i) => {
                    const miss = missingRequired(r);
                    return (
                      <tr key={i} className={miss.length ? 'row-error' : ''} title={miss.length ? `ناقص: ${miss.join('، ')}` : ''}>
                        <td>{i + 2}</td>
                        {active.columns.map((c) => <td key={c.key}>{r[c.key]}</td>)}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {rows.length > 100 && <p className="muted small">تظهر أول 100 صف فقط في المعاينة.</p>}
          </>
        )}

        {result && (
          <div className="result">
            <div className="kpis">
              <div className="kpi"><div className="muted small">جديد</div><div className="kpi-value">{result.created}</div></div>
              <div className="kpi"><div className="muted small">محدَّث</div><div className="kpi-value">{result.updated}</div></div>
              <div className={`kpi ${result.errors.length ? 'warn' : ''}`}>
                <div className="muted small">أخطاء</div><div className="kpi-value">{result.errors.length}</div>
              </div>
            </div>
            {result.errors.length > 0 && (
              <>
                <h3>الصفوف التي لم تُستورد</h3>
                <table>
                  <thead><tr><th>السطر في Excel</th><th>السبب</th></tr></thead>
                  <tbody>
                    {result.errors.map((e) => <tr key={e.row}><td>{e.row}</td><td>{e.message}</td></tr>)}
                  </tbody>
                </table>
                <p className="muted small">صحّح هذه الصفوف في الملف وأعد رفعه — الصفوف المستوردة سابقًا ستُحدَّث فقط ولن تتكرر.</p>
              </>
            )}
            <button className="btn" onClick={() => { setRows(null); setResult(null); setFileName(''); }}>استيراد ملف آخر</button>
          </div>
        )}
      </div>
    </Shell>
  );
}
