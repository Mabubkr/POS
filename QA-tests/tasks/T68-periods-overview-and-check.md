# T68-periods-overview-and-check: Period close page overview and readiness check (cancel path)

| Field | Value |
|---|---|
| Route | `/periods` |
| Source | `dashboard/app/periods/page.tsx` |
| Flow | Verify sync table, closed months table, run readiness check and cancel without closing |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- At least one branch exists.

## Test data
- Month to check: `2020-01` (an old month with no data, so the check is read-only).
- Branch: first option in the branch select.

## Steps
### TC-01: Page sections
1. Navigate to `http://localhost:3001/periods`.
2. Assert: page title `إقفال الأشهر ومزامنة الفروع`.
3. Assert: card heading `حالة مزامنة أجهزة الكاشير` with a badge either `كل الأجهزة متزامنة` or `N جهاز يحتاج متابعة`.
4. Assert: devices table headers `الجهاز`, `الفرع`, `آخر مزامنة`, `طلبات لم تُرسل`, `أقدم طلب معلّق`, `الحالة`.
5. Assert: card heading `إقفال شهر` with a branch select, a month input, and button `فحص الجاهزية`.
6. Assert: card heading `الأشهر المقفلة` with headers `الشهر`, `الفرع`, `الطلبات`, `المبيعات المقفلة`, `الضريبة`, `تسويات متأخرة`, `أُقفل في`, and either rows or the text `لم يُقفل أي شهر بعد`.
7. Assert: the month input defaults to the previous calendar month (format YYYY-MM).
8. Assert: requests `GET /api/v1/admin/sync-status`, `/admin/periods`, `/admin/branches` return 200.

### TC-02: Readiness check and cancel
1. Select the first branch and set the month input to `2020-01`.
2. Click `فحص الجاهزية`.
3. Assert: `GET /api/v1/admin/periods/check?branchId=<id>&month=2020-01` returns 200.
4. Assert: a wide dialog titled `إقفال 2020-01 — <branch name>` opens.
5. Assert: the dialog contains heading `أرقام الشهر حاليًا` with rows `عدد الطلبات`, `صافي المبيعات قبل الضريبة`, `ضريبة القيمة المضافة`, `الخصومات`, `الملغاة`, and `إجمالي المبيعات`.
6. Assert: the footer has a button `إلغاء`. Do not click `إقفال الشهر` or `إقفال رغم التحذيرات`.
7. Click `إلغاء`.
8. Assert: the dialog closes and no `POST /admin/periods/close` request is sent.

### TC-03: Reopen button cancel path (only if a closed month exists)
1. If the closed-months table has a row, click `إعادة فتح` on the first row.
2. When the browser confirm dialog `إعادة فتح <month> لـ <branch>؟` appears, dismiss it (Cancel).
3. Assert: no `DELETE /admin/periods/<id>` request is sent and the row remains.
4. If the table shows `لم يُقفل أي شهر بعد`, mark this TC as skipped (not failed).

## Assertions
- [ ] All three cards and their headers render
- [ ] Readiness check opens the modal with month totals
- [ ] Cancel does not close the period
- [ ] Reopen confirm is dismissed without any DELETE
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- `T68-01-periods-page.png` after TC-01
- `T68-02-check-modal.png` after TC-02 step 5

## Pass criteria
No period is closed or reopened by this run and all assertions hold.
