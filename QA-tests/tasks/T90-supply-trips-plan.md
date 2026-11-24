# T90-supply-trips-plan: Distribution trips list and planner modal

| Field | Value |
|---|---|
| Route | `/supply/trips` |
| Source | `dashboard/app/supply/trips/page.tsx` |
| Flow | Open planner, fill driver data, save a trip (if ready requests exist), cancel-path of depart |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 20 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) at http://localhost:3001.
- At least one warehouse/factory or supplying branch exists (otherwise "+ رحلة" is disabled; assert that and stop after TC-01).
- For TC-03 at least one ready request (approved/issued) exists for the chosen source.

## Test data
- Driver name: `سائق QA-<runId>`
- Driver phone: `0500000000`
- Notes: `رحلة QA-<runId>`

## Steps
### TC-01: Page elements
1. Navigate to http://localhost:3001/supply/trips.
2. Assert: title "رحلات التوزيع"; button "+ رحلة"; date input "اليوم" defaulting to today.
3. Assert: table headers "الرحلة", "من", "السيارة / السائق", "المحطات", "الحالة"; rows or the text "لا رحلات في هذا اليوم".
4. If no vehicles exist, assert hint "لم تُضف سيارات بعد: أضفها من إعدادات التوريد ← سيارات التوزيع (اختياري)." is visible.
5. Change "اليوم" to `2030-01-01`. Assert: text "لا رحلات في هذا اليوم". Restore today's date.

### TC-02: Planner modal
1. Click "+ رحلة". Assert: modal "رحلة جديدة" with "من (المستودع)", "اليوم", "السيارة" (option "— بلا سيارة مسجّلة —"), "السائق", "جوال السائق", "ملاحظات", headings "المحطات بالترتيب (N)" and "طلبات جاهزة للتحميل".
2. Fill "السائق" `سائق QA-<runId>`, "جوال السائق" `0500000000`, "ملاحظات" `رحلة QA-<runId>`.
3. Remove every picked stop using the "✕" buttons. Assert: heading "المحطات بالترتيب (0)", text "اختر طلبات من القائمة أدناه", and "حفظ الرحلة" is disabled.
4. If candidates exist, click "+ إضافة" on one. Assert: heading shows "(1)" and "حفظ الرحلة" is enabled; if two stops exist, "▼" on the first moves it to second place.

### TC-03: Save and open trip
1. If a stop is picked, click "حفظ الرحلة".
2. Assert: detail modal "الرحلة <number>" opens with badge "مخطَّطة", the driver name, headings "المحطات" and "قائمة التحميل", and the driver link input (aria-label "رابط السائق") containing "/driver?t=".
3. Assert: footer buttons "إلغاء الرحلة", "تعديل", "خروج الرحلة وصرف الطلبات".
4. Click "خروج الرحلة وصرف الطلبات". In the dialog "خروج الرحلة؟ تُصرف الطلبات المعتمدة من المستودع الآن." dismiss (Cancel). Assert: badge still "مخطَّطة".
5. Close the modal. Assert: the trip appears in the list for that day.
6. If no candidates existed, click "إلغاء" in the planner instead and assert no trip was added.

## Assertions
- [ ] Save is blocked with zero stops
- [ ] Trip is created in status "مخطَّطة"
- [ ] Departing is never confirmed (dialog dismissed)
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Trips list; planner modal; trip detail modal.

## Pass criteria
Planner behaves as asserted; no trip is departed or cancelled.
