-- فهرس على JournalLine.entryId: بدونه كان كل قيد يُحذف أو يُقرأ بأسطره يمسح جدول الأسطر كله (Postgres لا يفهرس المفتاح الأجنبي تلقائيًا).
-- docs/bugs/2026-12-10-journal-line-entry-index.md — يسرّع تصدير الدفتر ودفتر اليومية وحذف المنشأة، ولا يغيّر أي بيانات.
CREATE INDEX IF NOT EXISTS "JournalLine_entryId_idx" ON "JournalLine"("entryId");
