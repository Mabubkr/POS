-- قيود الدفتر بيوم العمل (منتصف ليل UTC) مثل بقية المستندات، فيطابق ميزانُ المراجعة تقاريرَ المبيعات وإقفالَ اليوم.
-- docs/bugs/2026-12-09-trial-balance-business-day.md — بيانات تجريبية فقط حتى الآن (لا تشغيل حقيقي)، فالتصحيح آمن.
-- يغيّر تاريخ القيد فقط (الفترة)، لا مبالغه ولا أسطره.

-- 1) تكلفة المبيعات وإلغاؤها ومرتجعها: يوم عمل الطلب نفسه (الإلغاء يُعكس في يوم الطلب، والمرتجع في يومه)
UPDATE "JournalEntry" e
SET date = o."businessDate"
FROM "Order" o
WHERE e."refType" = 'ORDER' AND e."refId" = o.id AND e.date <> o."businessDate";

-- 2) التوريد والاستلام والمشتريات النقدية: الوقت الفعلي ← يوم العمل ببداية يوم الفرع ومنطقته، وإلا إعداد المنشأة
--    (المعادلة نفسها في businessDateOf: الوقت المحلي ناقص بداية اليوم، ثم التاريخ)
UPDATE "JournalEntry" e
SET date = (
  ((e.date AT TIME ZONE 'UTC') AT TIME ZONE COALESCE(NULLIF(b.timezone, ''), 'Asia/Riyadh'))
  - make_interval(mins => COALESCE(b."dayCutoffMinutes", c."dayCutoffMinutes"))
)::date::timestamp
FROM "Company" c, "JournalEntry" x
LEFT JOIN "Branch" b ON b.id = x."branchId"
WHERE x.id = e.id
  AND c.id = e."companyId"
  AND e."refType" IN ('SUPPLY', 'SUPPLY_RETURN', 'SUPPLY_RECEIPT', 'PO_RECEIPT', 'SUPPLY_CREDIT', 'PETTY_PURCHASE')
  AND e.date::time <> '00:00:00';
