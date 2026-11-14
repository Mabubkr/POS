import { BadRequestException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/** بادئة كود الصنف حسب نوعه (وثيقة هيكل النظام 3.1) */
export const ITEM_PREFIX: Record<string, string> = { RAW: 'RM', PACKAGING: 'PK', PREPARED: 'SF', RESALE: 'RD' };
export const PRODUCT_PREFIX: Record<string, string> = { FG: 'FG', RD: 'RD' };

/** الكود التالي لبادئة: RM-0001، FG-0102… يتخطى أي كود مستخدم يدويًا */
export async function nextCode(db: Db, companyId: string, prefix: string, taken: (code: string) => Promise<boolean>) {
  for (let i = 0; i < 1000; i++) {
    const [r] = await db.$queryRaw<{ n: number }[]>`
      INSERT INTO "DocSequence" ("companyId", "docType", "next") VALUES (${companyId}::uuid, ${'CODE:' + prefix}, 2)
      ON CONFLICT ("companyId", "docType") DO UPDATE SET "next" = "DocSequence"."next" + 1
      RETURNING "next" - 1 AS n`;
    const code = `${prefix}-${String(r.n).padStart(4, '0')}`;
    if (!(await taken(code))) return code;
  }
  throw new BadRequestException('تعذّر توليد كود جديد');
}

/** كود يدوي: يبدأ ببادئة النوع، حروف إنجليزية كبيرة وأرقام وشرطات */
export function checkCode(code: string, prefix: string) {
  const c = code.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{1,31}$/.test(c)) throw new BadRequestException('الكود حروف إنجليزية وأرقام وشرطات');
  if (!c.startsWith(`${prefix}-`)) throw new BadRequestException(`كود هذا النوع يبدأ بـ ${prefix}-`);
  return c;
}

/** الكود ثابت: يُعيَّن مرة ولا يتغير ولا يُعاد استخدامه */
export function keepCode(existing: string | null, sent?: string | null) {
  if (existing && sent !== undefined && sent !== null && sent !== '' && sent.trim().toUpperCase() !== existing) {
    throw new BadRequestException(`الكود ${existing} ثابت ولا يتغير`);
  }
}

/**
 * كود لكل صنف ومنتج وإضافة بلا كود (نفس منطق ترحيل 20261114100000)، ثم ضبط عدّاد كل بادئة.
 * يُستخدم بعد إنشاء بيانات تجريبية أو استيراد جماعي.
 */
export async function backfillCodes(db: Db, companyId: string) {
  await db.$executeRaw`
    WITH n AS (
      SELECT id, (CASE type WHEN 'PREPARED' THEN 'SF-' WHEN 'PACKAGING' THEN 'PK-' WHEN 'RESALE' THEN 'RD-' ELSE 'RM-' END)
        || lpad(row_number() OVER (PARTITION BY type ORDER BY "createdAt", name)::text, 4, '0') AS code
      FROM "InventoryItem" WHERE sku IS NULL AND "companyId" = ${companyId}::uuid
    )
    UPDATE "InventoryItem" i SET sku = n.code FROM n
    WHERE i.id = n.id AND NOT EXISTS (SELECT 1 FROM "InventoryItem" x WHERE x."companyId" = i."companyId" AND x.sku = n.code)`;
  await db.$executeRaw`
    WITH n AS (
      SELECT id, kind || '-' || lpad(row_number() OVER (PARTITION BY kind ORDER BY "sortOrder", name)::text, 4, '0') AS code
      FROM "Product" WHERE sku IS NULL AND "parentId" IS NULL AND "companyId" = ${companyId}::uuid
    )
    UPDATE "Product" p SET sku = n.code FROM n
    WHERE p.id = n.id AND NOT EXISTS (SELECT 1 FROM "Product" x WHERE x."companyId" = p."companyId" AND x.sku = n.code)`;
  await db.$executeRaw`
    WITH n AS (
      SELECT m.id, 'MD-' || lpad(row_number() OVER (ORDER BY g.name, m.name)::text, 4, '0') AS code
      FROM "Modifier" m JOIN "ModifierGroup" g ON g.id = m."groupId" WHERE m.sku IS NULL AND g."companyId" = ${companyId}::uuid
    )
    UPDATE "Modifier" m SET sku = n.code FROM n WHERE m.id = n.id`;
  // الفئات والموظفون: CAT-0001 / EMP-0001 بعد أعلى كود موجود
  for (const [table, prefix, order] of [['Category', 'CAT', '"sortOrder", name'], ['User', 'EMP', '"createdAt"']] as const) {
    await db.$executeRawUnsafe(`
      WITH m AS (SELECT COALESCE(MAX(substring(code FROM '^${prefix}-([0-9]+)$')::int), 0) AS mx FROM "${table}" WHERE "companyId" = $1::uuid),
      n AS (SELECT id, '${prefix}-' || lpad((m.mx + row_number() OVER (ORDER BY ${order}, id))::text, 4, '0') AS code
            FROM "${table}", m WHERE code IS NULL AND "companyId" = $1::uuid)
      UPDATE "${table}" t SET code = n.code FROM n WHERE t.id = n.id`, companyId);
    await db.$executeRawUnsafe(`
      INSERT INTO "DocSequence" ("companyId", "docType", "next")
      SELECT $1::uuid, 'CODE:${prefix}', COALESCE(MAX(substring(code FROM '^${prefix}-([0-9]+)$')::int), 0) + 1 FROM "${table}" WHERE "companyId" = $1::uuid
      ON CONFLICT ("companyId", "docType") DO UPDATE SET "next" = GREATEST("DocSequence"."next", EXCLUDED."next")`, companyId);
  }
  await db.$executeRaw`
    INSERT INTO "DocSequence" ("companyId", "docType", "next")
    SELECT ${companyId}::uuid, 'CODE:' || substr(sku, 1, 2), MAX(substring(sku FROM '^[A-Z]{2}-([0-9]+)')::int) + 1
    FROM (
      SELECT sku FROM "InventoryItem" WHERE "companyId" = ${companyId}::uuid AND sku ~ '^[A-Z]{2}-[0-9]+$'
      UNION ALL SELECT sku FROM "Product" WHERE "companyId" = ${companyId}::uuid AND sku ~ '^[A-Z]{2}-[0-9]+$'
      UNION ALL SELECT m.sku FROM "Modifier" m JOIN "ModifierGroup" g ON g.id = m."groupId" WHERE g."companyId" = ${companyId}::uuid AND m.sku ~ '^[A-Z]{2}-[0-9]+$'
    ) c
    GROUP BY substr(sku, 1, 2)
    ON CONFLICT ("companyId", "docType") DO UPDATE SET "next" = GREATEST("DocSequence"."next", EXCLUDED."next")`;
}
