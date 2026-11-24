# T52-inventory-stock-types-validation-modals: Count, waste and transfer forms, drafts and cancel paths

| Field | Value |
|---|---|
| Route | `/inventory/stock` |
| Source | `dashboard/app/inventory/stock/page.tsx` |
| Flow | Type-specific forms, count fill, waste draft, delete-cancel, transfer branch selection |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 28 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- T51 completed (stock for `QA-<runId> حليب` is 5000 مل in the first branch).
- At least two branches exist for the transfer step; if only one branch exists, skip TC-03 steps 3 to 5 and assert the "إلى فرع" select is empty.

## Test data
- Count: `QA-<runId> حليب` counted 4800 (system 5000, difference -200).
- Waste: `QA-<runId> حليب` quantity 100, reason `QA-<runId> تالف`.
- Transfer: `QA-<runId> حليب` quantity 50 from first to second branch, notes `QA-<runId> تحويل`.

## Steps
### TC-01: Count form
1. Navigate to http://localhost:3001/inventory/stock (default tab "جرد").
2. Click "+ جرد".
3. Assert: modal title "جرد"; heading "الكميات المعدودة"; button "تعبئة كل الأصناف بأرصدة النظام"; headers الصنف, رصيد النظام, المعدود.
4. Select `QA-<runId> حليب` in line 1.
5. Assert: "رصيد النظام" cell shows "5,000 مل".
6. Enter 4800 in المعدود.
7. Assert: the difference label "(-200)" is shown with class neg.
8. Click "حفظ كمسودة".
9. Assert: POST /admin/inventory/documents returns 201; the row has البيان "1 صنف" and badge "مسودة" under tab "جرد".
10. Do not click "حذف" on the draft (destructive). Click "ترحيل" on the draft and dismiss the confirm "ترحيل المستند؟".
11. Assert: no POST /post request is sent and the badge remains "مسودة".

### TC-02: Waste form
1. Click tab "هالك" and assert the hint "تالف أو منتهي الصلاحية — يُخصم بمتوسط التكلفة".
2. Click "+ هالك".
3. Assert: modal title "هالك"; the field is labelled "السبب" (not "ملاحظات"); headers الصنف, الكمية.
4. Fill "السبب" with `QA-<runId> تالف`, select `QA-<runId> حليب`, quantity 100.
5. Click "حفظ كمسودة".
6. Assert: row with note `QA-<runId> تالف` and badge "مسودة".
7. Click "+ هالك" again and click "إلغاء".
8. Assert: no new POST request was sent.

### TC-03: Transfer form and post of the draft waste
1. Click tab "تحويل بين الفروع", click "+ تحويل بين الفروع".
2. Assert: labels "من فرع" and "إلى فرع" are shown and the date field is hidden; the "إلى فرع" select does not contain the branch chosen in "من فرع".
3. Fill "ملاحظات" `QA-<runId> تحويل`, select `QA-<runId> حليب`, quantity 50.
4. Click "حفظ كمسودة".
5. Assert: the row shows the branch text "<from> ← <to>" and badge "مسودة".
6. Click tab "هالك" and click "ترحيل" on the row `QA-<runId> تالف`; accept the confirm "ترحيل المستند؟" (record created in TC-02).
7. Assert: the row now shows badge "مرحّل" and a non-dash القيمة.
8. Navigate to http://localhost:3001/inventory.
9. Assert: the balance of `QA-<runId> حليب` in the first branch is "4,900 مل".

## Assertions
- [ ] Each type shows its own labels and hint
- [ ] Count shows system balance and signed difference
- [ ] Dismissed confirm sends no post request
- [ ] Posted waste reduces stock by 100 مل
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T52-01-count-form.png
- T52-02-waste-draft.png
- T52-03-transfer-form.png

## Pass criteria
All Assert lines hold; only the waste document created in this task is posted.
