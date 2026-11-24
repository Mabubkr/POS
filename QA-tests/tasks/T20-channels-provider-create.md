# T20-channels-provider-create: Create a delivery provider and verify it appears as a price column

| Field | Value |
|---|---|
| Route | `/channels` |
| Source | `dashboard/app/channels/page.tsx` |
| Flow | Add a delivery provider through the modal, verify table row and new price-matrix column |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 14 |

## Preconditions
- Dev server at http://localhost:3001, API at http://localhost:3000/api/v1.
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- At least one active product exists.

## Test data
- Provider name: `QA-<runId> هنقرستيشن`
- Markup: `20`
- Commission: `15.5`

## Steps
### TC-01: Create provider
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/channels.
3. Assert: page title "قنوات البيع والتوصيل" is visible; card heading "مزودو التوصيل" is visible.
4. Click the button "+ مزود توصيل".
5. Assert: modal titled "مزود توصيل جديد" opens; checkbox "نشط" is checked; markup field value is "0"; commission field value is "0".
6. Type `QA-<runId> هنقرستيشن` into the field labelled "الاسم *".
7. Set "زيادة تلقائية على الأسعار (%)" to `20`.
8. Set "عمولة المزود (%) — للتقارير" to `15.5`.
9. Click "حفظ".
10. Assert: modal closes.
11. Assert: the providers table has a row with "QA-<runId> هنقرستيشن", markup cell "20%", commission cell "15.50%", status "نشط".

### TC-02: Provider column in price matrix
1. In the card "الأسعار حسب القناة (شاملة الضريبة)" locate the table header.
2. Assert: headers "المنتج", "السعر الأساسي", "درايف ثرو", "محلي", "سفري", "توصيل خاص" are present.
3. Assert: a header "QA-<runId> هنقرستيشن" with sub-text "+20%" is present.

### TC-03: Edit provider to inactive
1. Click "تعديل" on the QA-<runId> row.
2. Assert: modal titled "تعديل مزود توصيل" opens with name prefilled and markup "20", commission "15.5".
3. Uncheck "نشط" and click "حفظ".
4. Assert: row status shows "موقوف" and the row has the dim style.
5. Assert: header "QA-<runId> هنقرستيشن" is no longer in the price matrix.

## Assertions
- [ ] Modal titles "مزود توصيل جديد" and "تعديل مزود توصيل" shown at the right time
- [ ] Provider row shows 20% and 15.50%
- [ ] Inactive provider removed from price columns
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Modal filled before save
- Providers table showing the new row
- Price matrix header with "+20%"

## Pass criteria
All TCs pass with every Assert true and no unexpected errors.
