Title: [المخزون/المحاسبة] تكلفة طلبات ما بعد منتصف الليل تُقيَّد في اليوم التقويمي لا في يوم العمل
Severity: Medium (accounting period mismatch: last-night cost of sales lands in the next day, and at month end in the next month)
Status: **Fixed** on branch `test/trial-balance-scrum-6` (PR #5). New entries are dated by business day. Existing rows are corrected by migration `20261209120000_journal_business_day` (no live data yet, so safe; locally 140,669 entries corrected, entry count and ledger balance unchanged).
Found by: testing agents run on SCRUM-6 (`backend/test/trial-balance.test.ts`, case B8)

Steps to reproduce:
1. Business day start = 4:00 AM (default, Settings → بداية يوم العمل).
2. A product with a recipe is sold at 03:30 Riyadh on day D (00:30 UTC).
3. The server sets `order.businessDate` = D-1 (correct; sales reports show it on D-1).
4. GET `/admin/inventory/reports/trial-balance?from=D-1&to=D-1` → cost of sales (5100) is 0.
5. Same for `from=D&to=D` → the cost is there.

Expected: the order's cost of sales is in the trial balance of its business day (D-1), the same day its sale appears in the sales reports.
Actual: it is in calendar day D.

With a different setting the window moves: start = midnight → orders 00:00–03:00 Riyadh land on the previous day; start = 6:00 → orders 03:00–06:00 land on the next day. Only the 00:00–03:00 window happens to match with the default 4:00 start.

Evidence: B8 fails with `تكلفة الطلب ليست في يوم عمله 2026-12-06` (0 !== 100). Currently marked `todo`.
Local data: 140,628 `ORDER` journal entries use the real order time; none fall in the affected hours only because the demo generator creates no late-night orders.

Suspected cause:
- `backend/src/inventory/stock.service.ts` `consume()`: `journal(tx, { ..., date: order.createdAt, refType: 'ORDER' })` stores the real time.
- Every other document (purchase invoice, transfer, waste, count, production, supplier payment) stores a date only (midnight UTC), and `trialBalance()` filters by UTC day. Those are correct.
- Also real-time dates: `supply/supply.service.ts` (`SUPPLY`, `new Date()`), `supply/purchase-orders.service.ts` (`PO_RECEIPT`, `now`), `supply/credit-notes.ts` (`SUPPLY_CREDIT`, `new Date()`), and probably `PETTY_PURCHASE`.

Fix (recommended): store the business date, like the other documents.
- `ORDER`: `date: order.businessDate` (pass it into `consume()`), falling back to `businessDateOf(order.createdAt, cutoff, tz)`.
- `SUPPLY`, `PO_RECEIPT`, `SUPPLY_CREDIT`, `PETTY_PURCHASE`: `businessDateOf(now, branch cutoff ?? company cutoff, branch tz)` from `org/business-day.ts`.
- Do not change `trialBalance()` to use `dayBounds()`: midnight-UTC document dates would then move to the previous business day.
- Existing rows: a one-off migration can set `JournalEntry.date` for `ORDER` entries to the order's `businessDate`. Posted entries are immutable in content; this only corrects the period they belong to, so confirm with the accountant before running it.

After the fix, remove `todo` from B8.

Domain rule touched: business day start from settings applies to reports and day close (Settings → بداية يوم العمل).
