# T66-payment-methods-create-edit: Create and edit a payment method

| Field | Value |
|---|---|
| Route | `/payment-methods` |
| Source | `dashboard/app/payment-methods/page.tsx` |
| Flow | Create tender, verify row, edit name and deactivate, verify quick-add and cancel |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 22 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- Let RID be the first 8 characters of runId in upper case (code limit is 20 chars).

## Test data
- Code: `QA<RID>` (typed lower case, expected upper-cased)
- Name: `QA-<runId> دفع`
- English name: `QA Pay`
- Kind: `أونلاين`
- SAP account: `110299`
- Sort order: `50`
- Requires reference: checked
- Edited name: `QA-<runId> دفع 2`

## Steps
### TC-01: Page layout
1. Navigate to `http://localhost:3001/payment-methods`.
2. Assert: title `طرق الدفع` and button `+ طريقة دفع` are visible.
3. Assert: table headers are `الكود`, `الطريقة`, `التصنيف`, `حساب SAP`, `رقم العملية`, `الحالة`.
4. Assert: the quick-add line `إضافة سريعة:` lists buttons only for suggestions not yet present (among `أمريكان إكسبريس`, `STC Pay`, `Apple Pay`, `تمارا`, `تابي`, `بطاقة هدية`).

### TC-02: Create
1. Click `+ طريقة دفع`.
2. Assert: dialog `طريقة دفع جديدة` opens with `التصنيف *` defaulting to `بطاقة` and hint `جهاز نقاط البيع: مدى، فيزا، ماستركارد، أمريكان إكسبريس`.
3. Type code `qa<rid lower>` in `الكود *`.
4. Assert: the field displays the upper-cased value `QA<RID>`.
5. Select kind `أونلاين`.
6. Assert: hint changes to `مدفوع مسبقًا: تطبيقات التوصيل، رابط دفع، STC Pay`.
7. Fill `الاسم في الكاشير والإيصال *` with `QA-<runId> دفع` (max 30 chars; shorten runId if needed).
8. Fill `بالإنجليزية` with `QA Pay`, `حساب الأستاذ في SAP` with `110299`, `ترتيب الظهور` with `50`.
9. Check `يطلب رقم العملية من الكاشير (رقم الإيصال من جهاز الشبكة أو التطبيق)`; keep `مفعّلة في الكاشير` checked.
10. Click `حفظ`.
11. Assert: `POST /api/v1/admin/tenders` returns 2xx with `kind:"ONLINE"`, `requiresRef:true`, `isActive:true`, `sortOrder:50`.
12. Assert: the dialog closes and a row shows code `QA<RID>`, name `QA-<runId> دفع`, English `QA Pay`, kind `أونلاين`, SAP `110299`, ref `مطلوب`, badge `مفعّلة`.

### TC-03: Edit and deactivate
1. Click `تعديل` on the new row.
2. Assert: dialog title is `تعديل: QA-<runId> دفع`, the code input is read-only (title `الكود ثابت لا يتغير`).
3. Change the name to `QA-<runId> دفع 2` and uncheck `مفعّلة في الكاشير`.
4. Click `حفظ`.
5. Assert: `PUT /api/v1/admin/tenders/<id>` returns 2xx.
6. Assert: the row shows the new name, badge `موقوفة`, and has class `dim`.

### TC-04: Quick add and cancel
1. If a quick-add button exists, click it (for example `تمارا`).
2. Assert: dialog `طريقة دفع جديدة` opens prefilled with the suggestion code and name.
3. Click `إلغاء`.
4. Assert: the dialog closes and no new row was added and no POST was sent.

## Assertions
- [ ] Code auto-upper-cased
- [ ] Kind hint changes with selection
- [ ] Created row shows all entered values
- [ ] Edit locks the code and persists deactivation
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- `T66-01-list.png` after TC-01
- `T66-02-create-filled.png` before TC-02 step 10
- `T66-03-row-created.png` after TC-02 step 12
- `T66-04-row-inactive.png` after TC-03 step 6

## Pass criteria
Tender `QA<RID>` exists, inactive, with the edited name. The page has no delete action; leave the QA record in place.
