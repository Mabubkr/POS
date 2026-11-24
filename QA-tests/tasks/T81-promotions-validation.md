# T81-promotions-validation: Promotion form validation messages

| Field | Value |
|---|---|
| Route | `/promotions` |
| Source | `dashboard/components/PromotionForm.tsx` (opened from `dashboard/app/promotions/page.tsx`) |
| Flow | Submit invalid promotion forms and read the validation errors |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 22 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) at http://localhost:3001.
- Navigate to http://localhost:3001/promotions and wait for "+ عرض جديد" to be enabled.

## Test data
- Name: `QA-<runId> خطأ`
- Invalid percent values: `0`, `101`
- Dates: start `2030-02-10`, end `2030-02-01`

## Steps
### TC-01: Name required
1. Click "+ عرض جديد".
2. Leave "الاسم بالعربية *" empty and click "حفظ العرض".
3. Assert: error "اكتب اسم العرض (يظهر للكاشير وعلى الإيصال)" is shown in the modal footer and the modal stays open.
4. Fill name with a single character `ا`; click "حفظ العرض". Assert: same error.

### TC-02: Percent range
1. Fill name `QA-<runId> خطأ`.
2. Select kind "نسبة خصم"; set "نسبة الخصم (%)" to `0`; click "حفظ العرض".
3. Assert: error "النسبة بين 1 و100".
4. Set it to `101`; click "حفظ العرض". Assert: error "النسبة بين 1 و100".

### TC-03: Fixed price and buy/get rules
1. Click kind card "سعر ثابت" with no product or category chosen and price `10`; click "حفظ العرض".
2. Assert: error "السعر الثابت يحتاج صنفًا أو فئة محددة".
3. Set price to `0`; click "حفظ العرض". Assert: error "اكتب السعر الثابت".
4. Click kind card "مبلغ خصم"; set amount to `0`; click "حفظ العرض". Assert: error "اكتب مبلغ الخصم".
5. Click kind card "اشترِ واحصل"; set "اشترِ (عدد)" to `0`; click "حفظ العرض". Assert: error "حدّد كمية الشراء وكمية الهدية".
6. Set "اشترِ (عدد)" `2`, "واحصل على (عدد)" `1`, "خصم الهدية (%)" `150`; click "حفظ العرض". Assert: error "نسبة الخصم على الهدية بين 1 و100".

### TC-04: Dates and hours
1. Click kind card "نسبة خصم" with percent `10`.
2. Set "يبدأ في (اختياري)" `2030-02-10` and "ينتهي في (اختياري)" `2030-02-01`; click "حفظ العرض".
3. Assert: error "تاريخ النهاية قبل البداية" (or the end date input is clamped by its min attribute; if clamped, assert the input value equals `2030-02-10`).
4. Clear both dates; click "فترة محددة"; set both times equal; click "حفظ العرض".
5. Assert: error "حدّد بداية الفترة ونهايتها (مختلفتين)".
6. Click "إلغاء". Assert: modal closes and no new card named `QA-<runId> خطأ` exists.

## Assertions
- [ ] Each invalid input shows the exact Arabic message from the source
- [ ] Modal stays open on every validation failure
- [ ] No promotion is created
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Error for empty name; error for percent range; error for fixed price.

## Pass criteria
All seven distinct error messages are shown exactly and no record is created.
