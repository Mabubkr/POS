import { Writable } from 'stream';
import { PrismaService } from '../prisma/prisma.service';
import { tablesInOrder } from './ops.controller';
import { ZipWriter } from './zip';

/**
 * بيانات منشأة واحدة عبر كل الجداول: يُستنتج انتماء كل جدول للمنشأة من قاعدة البيانات نفسها
 * (عمود companyId، أو سلسلة مفاتيح أجنبية تنتهي بجدول فيه companyId)، فلا يُنسى جدول يُضاف لاحقًا.
 * يُستخدم في: تصدير بيانات المنشأة، وحذف الشركات التجريبية.
 */

/** بيانات المنصة وليست ملكًا للمنشأة */
const PLATFORM_TABLES = new Set(['PlatformAdmin', 'Plan', 'StoredFile', 'BackupLog', 'ContactMessage', 'DemoRequest', 'ErrorLog', 'ServerMetric']);
/** أعمدة سرية لا تخرج في التصدير أبدًا */
const SECRET_COL = /hash|secret|privatekey|providerkey|token|apikey|password/i;

interface Fk { child: string; col: string; parent: string; pcol: string }
export interface ScopedTable { table: string; where: string; columns: string[]; hasId: boolean; selfRefs: string[] }

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;

export async function companyTables(prisma: PrismaService): Promise<ScopedTable[]> {
  const order = await tablesInOrder(prisma);
  const cols = await prisma.$queryRaw<{ t: string; c: string; dt: string }[]>`
    SELECT table_name AS t, column_name AS c, data_type AS dt FROM information_schema.columns WHERE table_schema = 'public' ORDER BY ordinal_position`;
  const fks = await prisma.$queryRaw<Fk[]>`
    SELECT kcu.table_name AS child, kcu.column_name AS col, ccu.table_name AS parent, ccu.column_name AS pcol
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
    JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
    WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'`;
  const colsOf = (t: string) => cols.filter((c) => c.t === t);
  const hasCompany = (t: string) => colsOf(t).some((c) => c.c === 'companyId');

  // شرط الانتماء للمنشأة ($1 = معرّف المنشأة)
  let n = 0;
  const cond = (t: string, alias: string, depth: number): string | null => {
    if (t === 'Company') return `${alias}."id" = $1::uuid`;
    if (hasCompany(t)) return `${alias}."companyId" = $1::uuid`;
    if (depth >= 4) return null;
    const ups = fks.filter((f) => f.child === t && f.parent !== t && !PLATFORM_TABLES.has(f.parent))
      // الأقرب أولًا: أب فيه companyId مباشرة
      .sort((a, b) => Number(hasCompany(b.parent)) - Number(hasCompany(a.parent)));
    for (const f of ups) {
      const p = `p${++n}`;
      const inner = cond(f.parent, p, depth + 1);
      if (inner) return `EXISTS (SELECT 1 FROM ${q(f.parent)} ${p} WHERE ${p}.${q(f.pcol)} = ${alias}.${q(f.col)} AND ${inner})`;
    }
    return null;
  };

  const out: ScopedTable[] = [];
  for (const t of order) {
    if (PLATFORM_TABLES.has(t)) continue;
    let where = cond(t, 'x', 0);
    if (!where) continue;
    // ملاحظات فريق المنصة الداخلية على التذاكر ليست للمنشأة
    if (t === 'SupportMessage') where += ' AND NOT x."internal"';
    const tc = colsOf(t);
    out.push({
      table: t,
      where,
      columns: tc.filter((c) => !SECRET_COL.test(c.c) && c.dt !== 'bytea').map((c) => c.c),
      hasId: tc.some((c) => c.c === 'id'),
      selfRefs: fks.filter((f) => f.child === t && f.parent === t).map((f) => f.col),
    });
  }
  return out;
}

const csvCell = (v: unknown) => {
  if (v == null) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** وصف عربي لأهم الجداول في ملف «اقرأني» */
const LABELS: Record<string, string> = {
  Company: 'بيانات المنشأة', Branch: 'الفروع', Region: 'المناطق', Device: 'أجهزة الكاشير', DiningTable: 'الطاولات',
  User: 'الموظفون (دون كلمات المرور ورموز PIN)', Role: 'الأدوار والصلاحيات', Category: 'فئات المنيو', Product: 'المنتجات',
  ModifierGroup: 'مجموعات الإضافات', Modifier: 'الإضافات', Order: 'الطلبات والفواتير', OrderItem: 'أصناف الطلبات',
  Payment: 'المدفوعات', Shift: 'الورديات', Tender: 'طرق الدفع', DeliveryProvider: 'تطبيقات التوصيل',
  ZatcaDocument: 'مستندات الفوترة الإلكترونية', AuditLog: 'سجل التدقيق', SupportTicket: 'تذاكر الدعم', SupportMessage: 'رسائل الدعم',
  SupportAccess: 'أذونات دخول الدعم الفني', Franchisee: 'شركات الامتياز', FranchiseStatement: 'كشوف مستحقات الامتياز',
};

/**
 * يكتب ملف ZIP لبيانات المنشأة: ملف CSV لكل جدول (يفتح في Excel بالعربية)، والصور المرفوعة،
 * وملف «اقرأني» بعدد السجلات. يُرجع إجمالي السجلات.
 */
export async function writeCompanyExport(prisma: PrismaService, companyId: string, out: Writable, meta: { companyName: string; by: string }) {
  const zip = new ZipWriter(out);
  const tables = await companyTables(prisma);
  const counts: [string, number][] = [];
  const files = new Set<string>();
  let total = 0;

  for (const t of tables) {
    let rows = 0;
    await zip.file(`csv/${t.table}.csv`, async (write) => {
      await write('﻿' + t.columns.map(csvCell).join(',') + '\r\n');
      let lastId: string | null = null;
      for (let offset = 0; ; offset += 2000) {
        // الترقيم بالمعرّف (أسرع في الجداول الكبيرة)، وبالموضع لما لا معرّف له
        const sql = t.hasId
          ? `SELECT row_to_json(x) AS r FROM ${q(t.table)} x WHERE ${t.where}${lastId ? ` AND x."id"::text > $2` : ''} ORDER BY x."id"::text LIMIT 2000`
          : `SELECT row_to_json(x) AS r FROM ${q(t.table)} x WHERE ${t.where} ORDER BY ctid LIMIT 2000 OFFSET ${offset}`;
        const chunk: { r: Record<string, unknown> }[] = await prisma.$queryRawUnsafe(sql, companyId, ...(t.hasId && lastId ? [lastId] : []));
        if (!chunk.length) break;
        let buf = '';
        for (const { r } of chunk) {
          buf += t.columns.map((c) => {
            const v = r[c];
            if (typeof v === 'string' && v.startsWith('/uploads/')) files.add(v);
            return csvCell(v);
          }).join(',') + '\r\n';
        }
        await write(buf);
        rows += chunk.length;
        if (t.hasId) lastId = String(chunk[chunk.length - 1].r.id);
        if (chunk.length < 2000) break;
      }
    });
    counts.push([t.table, rows]);
    total += rows;
  }

  // الصور المرفوعة (الشعار وصور المنتجات)
  let images = 0;
  for (const path of files) {
    const f = await prisma.storedFile.findUnique({ where: { path } });
    if (!f) continue;
    await zip.file(`files${path}`, async (write) => write(Buffer.from(f.data)));
    images++;
  }

  const stamp = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
  const readme = [
    `تصدير بيانات المنشأة: ${meta.companyName}`,
    `التاريخ: ${stamp} (بتوقيت الرياض) — بواسطة: ${meta.by}`,
    '',
    'المحتوى:',
    '• مجلد csv: ملف لكل جدول، يفتح في Excel (ترميز UTF-8). الصف الأول أسماء الأعمدة.',
    '• مجلد files: الشعار وصور المنتجات المرفوعة.',
    '',
    'ملاحظات:',
    '• المبالغ بالهللة (اقسم على 100 لتحصل على الريال).',
    '• التواريخ بتوقيت UTC (أضف 3 ساعات لتوقيت الرياض).',
    '• لا يشمل التصدير كلمات المرور ولا رموز PIN ولا مفاتيح الربط مع الهيئة (لأسباب أمنية).',
    '• يُلزم نظام ضريبة القيمة المضافة بحفظ الفواتير والسجلات مدة نظامية؛ احتفظ بهذا الملف في مكان آمن.',
    '',
    `عدد السجلات: ${total.toLocaleString('en-US')} · الصور: ${images}`,
    '',
    ...counts.filter(([, n]) => n > 0).map(([t, n]) => `${t}.csv  ${n.toLocaleString('en-US')}${LABELS[t] ? `  — ${LABELS[t]}` : ''}`),
    '',
  ].join('\r\n');
  await zip.file('اقرأني.txt', (write) => write('﻿' + readme));
  await zip.finish();
  return { rows: total, images, tables: counts.length };
}

/**
 * حذف كل بيانات منشأة نهائيًا (للشركات التجريبية فقط — الشرط يُتحقق منه قبل الاستدعاء).
 * يحذف الجداول بعكس ترتيب الاعتماد داخل معاملة واحدة: إما يُحذف كل شيء أو لا شيء.
 */
export async function purgeCompany(prisma: PrismaService, companyId: string) {
  const tables = await companyTables(prisma);
  // الصور المرتبطة قبل حذف السجلات التي تشير إليها
  const paths = new Set<string>();
  for (const t of tables.filter((x) => ['Company', 'Product', 'Category', 'Branch'].includes(x.table))) {
    const col = t.columns.filter((c) => /url$/i.test(c));
    if (!col.length) continue;
    const rows = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(`SELECT ${col.map(q).join(', ')} FROM ${q(t.table)} x WHERE ${t.where}`, companyId);
    for (const r of rows) for (const v of Object.values(r)) if (typeof v === 'string' && v.startsWith('/uploads/')) paths.add(v);
  }
  let rows = 0;
  await prisma.$transaction(async (tx) => {
    for (const t of [...tables].reverse()) {
      // سجلات تشير لسجلات من نفس الجدول (المقاسات ← الصنف الأب، المرتجع ← الطلب الأصلي)
      for (const c of t.selfRefs) await tx.$executeRawUnsafe(`UPDATE ${q(t.table)} x SET ${q(c)} = NULL WHERE ${t.where} AND x.${q(c)} IS NOT NULL`, companyId);
      rows += await tx.$executeRawUnsafe(`DELETE FROM ${q(t.table)} x WHERE ${t.where}`, companyId);
    }
    if (paths.size) await tx.storedFile.deleteMany({ where: { path: { in: [...paths] } } });
  }, { timeout: 120_000, maxWait: 10_000 });
  return { rows, files: paths.size };
}
