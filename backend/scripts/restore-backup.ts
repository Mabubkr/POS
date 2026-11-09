/**
 * استعادة نسخة احتياطية أُخذت من لوحة المنصة (pos-backup-*.json.gz) إلى قاعدة بيانات جديدة.
 *
 *   1) أنشئ قاعدة فارغة وطبّق عليها الجداول:   npx prisma migrate deploy
 *   2) شغّل:   npx ts-node --transpile-only scripts/restore-backup.ts <مسار الملف>
 *
 * يرفض العمل إن كانت القاعدة الهدف تحتوي بيانات، أو إن كان إصدار الجداول مختلفًا عن النسخة.
 * كل شيء داخل معاملة واحدة: إما أن تُستعاد النسخة كاملة أو لا يتغير شيء.
 */
import { createReadStream } from 'fs';
import { createInterface } from 'readline';
import { createGunzip } from 'zlib';
import { PrismaClient } from '@prisma/client';

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('حدد ملف النسخة: scripts/restore-backup.ts <file.json.gz>');
  const prisma = new PrismaClient();
  const lines = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });

  let header: { format: string; version: number; createdAt: string; migrations: string[]; tables: string[] } | null = null;
  const chunks: { table: string; rows: unknown[] }[] = [];
  let endRows = -1;
  for await (const line of lines) {
    if (!line.trim()) continue;
    const o = JSON.parse(line);
    if (!header) {
      if (o.format !== 'pos-backup') throw new Error('الملف ليس نسخة احتياطية لهذا النظام');
      header = o;
    } else if (o.end) endRows = o.rows;
    else chunks.push(o);
  }
  if (!header) throw new Error('الملف فارغ');
  const total = chunks.reduce((s, c) => s + c.rows.length, 0);
  if (endRows !== total) throw new Error(`الملف غير مكتمل (${total} من ${endRows} صف) — ربما انقطع التنزيل`);

  // نفس إصدار الجداول
  const have = (await prisma.$queryRaw<{ name: string }[]>`SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name`).map((m) => m.name);
  const missing = header.migrations.filter((m) => !have.includes(m));
  if (missing.length) throw new Error(`القاعدة الهدف أقدم من النسخة — شغّل prisma migrate deploy أولًا. الناقص: ${missing.join(', ')}`);

  // القاعدة الهدف يجب أن تكون فارغة
  for (const t of header.tables) {
    const [r] = await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT COUNT(*)::int AS n FROM "${t}"`);
    if (r.n > 0) throw new Error(`القاعدة الهدف ليست فارغة (الجدول ${t} فيه ${r.n} صف) — الاستعادة تكون إلى قاعدة جديدة فقط`);
  }

  console.log(`نسخة ${header.createdAt}: ${header.tables.length} جدول، ${total} صف`);
  await prisma.$transaction(async (tx) => {
    for (const t of header!.tables) {
      const parts = chunks.filter((c) => c.table === t);
      for (const c of parts) {
        await tx.$executeRawUnsafe(`INSERT INTO "${t}" SELECT * FROM json_populate_recordset(NULL::"${t}", $1::json)`, JSON.stringify(c.rows));
      }
      const n = parts.reduce((s, c) => s + c.rows.length, 0);
      if (n) console.log(`  ${t}: ${n}`);
    }
    // العدّادات التلقائية (مثل رقم التذكرة) تبدأ بعد أكبر قيمة مستعادة
    const seqs = await tx.$queryRaw<{ t: string; c: string; s: string }[]>`
      SELECT c.table_name AS t, c.column_name AS c, pg_get_serial_sequence('"' || c.table_name || '"', c.column_name) AS s
      FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.column_default LIKE 'nextval(%'`;
    for (const q of seqs) {
      if (q.s) await tx.$executeRawUnsafe(`SELECT setval('${q.s}', COALESCE((SELECT MAX("${q.c}") FROM "${q.t}"), 0) + 1, false)`);
    }
  }, { timeout: 10 * 60_000, maxWait: 60_000 });
  console.log('تمت الاستعادة بنجاح.');
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error('فشلت الاستعادة:', e.message ?? e);
  process.exit(1);
});
