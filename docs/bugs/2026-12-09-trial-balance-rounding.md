Title: [المخزون/المحاسبة] ميزان المراجعة يقرّب كل حساب وحده فقد يُظهر قيدًا متوازنًا «غير متوازن»
Severity: Low (latent: does not happen with current data)
Status: **Fixed** on branch `test/trial-balance-scrum-6` (PR #5): `trialBalance()` now totals the exact sums and rounds once. `journal()` was left unchanged on purpose: making it throw on a fraction could block order posting in production.
Found by: testing agents run on SCRUM-6 (`backend/test/trial-balance.test.ts`, case B3)

Steps to reproduce:
1. Post one balanced journal entry with fractional halalas, e.g. 1100 debit 100.40, 5100 debit 100.40, 2100 credit 200.80.
2. GET `/admin/inventory/reports/trial-balance` for that period, all branches.

Expected: totalDebit == totalCredit (the entry balances exactly).
Actual: totalDebit 200, totalCredit 201 → the page shows «غير متوازن» for all branches.

Evidence: `node test/run.cjs trial-balance` → B3 fails with `مدين 200 ≠ دائن 201` (currently marked `todo`).

Why it does not happen today: `journal()` in `backend/src/inventory/ledger.ts` is the only writer of journal lines and all callers pass whole halalas. Local DB check on 2026-12-09: 0 of 912,488 journal lines have a fraction. But `JournalLine.debit/credit` are `Decimal(24,2)` and `journal()` does not check `Number.isInteger(amount)`, so one future caller with a fraction would trigger it.

Suspected cause: `backend/src/inventory/stock.service.ts` `trialBalance()` rounds each account's sum (`Fx.of(sum).round()`) and then adds the rounded values for the totals.

Fix options (pick one):
- In `journal()`, reject non-integer amounts (`if (!Number.isInteger(l.amount)) throw ...`). Keeps the rule "money is integer halalas" enforced at the single write point. Preferred.
- Or in `trialBalance()`, compute totals from the exact sums and round once.

After the fix, remove `todo` from B3 (or rewrite it to assert `journal()` rejects fractions).

Domain rule touched: "Money is an integer in halalas. No floats." (`CLAUDE.md`)
