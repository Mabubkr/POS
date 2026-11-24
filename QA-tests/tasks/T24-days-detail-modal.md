# T24-days-detail-modal: Business day detail modal, close-day cancel path and shift recount

| Field | Value |
|---|---|
| Route | `/days` |
| Source | `dashboard/app/days/page.tsx` |
| Flow | Open day detail, verify sections, dismiss close-day confirm, recount validation |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 18 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- At least one business day exists in the last 30 days (choose "30 يومًا"). For TC-03 a day with a closed shift exists and the admin has the shifts.recount permission; otherwise TC-03 is recorded as skipped (no "تصحيح العدّ" button).

## Test data
- Recount amount: `150.75`
- Short reason (invalid): `ab`
- Valid reason: `QA-<runId> نقد في الدرج الثاني لم يُعدّ`

## Steps
### TC-01: Open detail modal
1. Navigate to http://localhost:3001/days and click "30 يومًا".
2. Click the first table row (hover title "التفاصيل").
3. Assert: modal opens with a title containing "— يوم " and the day date.
4. Assert: rows "الحالة", "حدود اليوم", "الطلبات المدفوعة", "الصافي قبل الضريبة", "الخصومات (صافي)", "المرتجعات", "الملغاة قبل الدفع", "صافي المبيعات" are visible.
5. Assert: headings "حسب طريقة الدفع (بعد المرتجعات)", "الصندوق", "الورديات" are visible.
6. Assert: rows "العهدة الافتتاحية", "النقد المتوقع (الورديات المغلقة)", "النقد المعدود", "العجز / الزيادة" are visible.

### TC-02: Close-day confirm dismissed
1. If a row with badge "مفتوح" and waiting text "اليوم لم ينتهِ بعد" exists, open it; otherwise skip to step 5.
2. Click "إقفال اليوم الآن".
3. Assert: a browser confirm dialog with text "إقفال يوم العمل الآن؟ أي وردية تُفتح بعده في الفرع تتبع اليوم التالي." appears.
4. Dismiss (Cancel) the dialog. Assert: no POST to /business-days/<id>/close is sent and the badge stays "مفتوح".
5. Click "إغلاق". Assert: modal closes.

### TC-03: Recount validation and cancel
1. Open a day with a closed shift; click "تصحيح العدّ".
2. Assert: card "تصحيح النقد المعدود — وردية" appears; "حفظ التصحيح" is enabled only when amount is non-empty and reason has at least 3 characters.
3. Type `ab` into "السبب *". Assert: "حفظ التصحيح" is disabled.
4. Clear "المبلغ المعدود الصحيح (ريال)" and type `150.75`; type reason `QA-<runId> نقد في الدرج الثاني لم يُعدّ`. Assert: button enabled.
5. Click "إلغاء". Assert: the recount card disappears and no POST to /recount is sent.

## Assertions
- [ ] Modal sections present
- [ ] Close-day confirm text exact and dismissal sends nothing
- [ ] Recount validation gates the save button
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Detail modal
- Recount card with disabled button

## Pass criteria
TC-01 and TC-02 pass; TC-03 passes or is skipped with the stated reason.
