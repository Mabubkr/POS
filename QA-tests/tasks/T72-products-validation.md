# T72-products-validation: Product form validation messages

| Field | Value |
|---|---|
| Route | `/products` |
| Source | `dashboard/app/products/page.tsx` |
| Flow | Trigger required-field, price, size and RD stock validation errors |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 20 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- At least one active category exists.

## Test data
- Name: `QA-<runId> validation`
- Size rows: preset button `صغير / وسط / كبير` (prices left empty)
- Duplicate size code probe: `M` typed twice

## Steps
### TC-01: Required name and price
1. Navigate to `http://localhost:3001/products` and click `+ منتج جديد`.
2. Click `حفظ` with everything empty.
3. Assert: footer error `اسم المنتج مطلوب`; no POST sent.
4. Fill `الاسم بالعربية *` with `QA-<runId> validation`, leave `السعر شامل الضريبة (ر.س) *` empty, and click `حفظ`.
5. Assert: footer error `السعر مطلوب`.
6. Open the select `التصنيف *`, choose `— اختر —`, fill price `5`, click `حفظ`.
7. Assert: footer error `اختر التصنيف` (this check runs before the price check, so verify it also on step 4 if the default category is empty).

### TC-02: Size validation
1. Choose a real category and fill price `5`.
2. In section `المقاسات` click `صغير / وسط / كبير`.
3. Assert: a table with three rows (`صغير`/`S`, `وسط`/`M`, `كبير`/`L`) and the price field of the main form is replaced by a disabled field with value `حسب المقاس — أدناه`.
4. Click `حفظ`.
5. Assert: footer error `أكمل كل مقاس: الاسم، الرمز (حرف أو رقم إنجليزي مثل S)، والسعر`.
6. Fill prices `5`, `6`, `7`, then change the code of row 3 to `M`.
7. Click `حفظ`.
8. Assert: footer error `رمز المقاس مكرر`.
9. Assert: no POST to `/admin/menu/products` was sent in this TC.
10. Assert: the `نوع المنتج` select is disabled while size rows exist.

### TC-03: RD product needs a stock item
1. Remove all unsaved size rows by clicking each `✕` (aria-label `حذف`).
2. Select `نوع المنتج` = `RD · جاهز يُباع كما هو (مياه، معجنات جاهزة)`.
3. Assert: a select `صنف المخزون الذي يُخصم (1 لكل بيع) *` appears and the `المقاسات` section is hidden.
4. Fill price `5` and click `حفظ`.
5. Assert: footer error `اختر صنف المخزون الذي يُخصم عند بيع المنتج الجاهز`.
6. Click `إلغاء`.
7. Assert: dialog closes and no product named `QA-<runId> validation` is listed.

## Assertions
- [ ] `اسم المنتج مطلوب`, `اختر التصنيف`, `السعر مطلوب` shown
- [ ] Size completeness and duplicate-code errors shown
- [ ] RD stock-item error shown
- [ ] No product written to the backend
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- `T72-01-name-required.png` after TC-01 step 3
- `T72-02-size-error.png` after TC-02 step 5
- `T72-03-rd-error.png` after TC-03 step 5

## Pass criteria
Every listed message appears verbatim and no record is created.
