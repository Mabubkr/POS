# T89-supply-settings-vehicles-par: Supply settings tabs, add vehicle, edit par levels, flow settings

| Field | Value |
|---|---|
| Route | `/supply/settings` |
| Source | `dashboard/app/supply/settings/page.tsx` |
| Flow | Navigate tabs, add and edit a vehicle, save par levels and flow |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 26 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) at http://localhost:3001.

## Test data
- Vehicle name: `سيارة QA-<runId>`, plate: `QA-<runId>`
- Edited vehicle name: `سيارة QA-<runId> معدلة`

## Steps
### TC-01: Tabs
1. Navigate to http://localhost:3001/supply/settings.
2. Assert: title "إعدادات التوريد"; tabs "مستويات الفروع" (active by default), "أسعار توريد الامتياز", "مراحل الاعتماد", "سيارات التوزيع".
3. Assert on "مستويات الفروع": select "الفرع", headers "الصنف", "الحد الأدنى", "الحد الأعلى", "وحدة التخزين", button "حفظ المستويات"; rows or the text "لا أصناف تُورَّد من المستودع".
4. Click "مراحل الاعتماد". Assert: headers "الفرع", "المرحلة الأولى", "المرحلة الثانية", "تغطية الطلب المقترح"; rows "الفروع المملوكة" and "فروع الامتياز"; checkboxes "مراجعة المبيعات" and "اعتماد المالية"; button "حفظ".
5. Click "حفظ". Assert: "حُفظ ✓" appears.
6. Click "أسعار توريد الامتياز". Assert: button "+ قائمة أسعار" and headers "القائمة", "تسري على", "من تاريخ", "الأصناف", "الحالة".

### TC-02: Add and edit a vehicle
1. Click "سيارات التوزيع". Assert: button "+ سيارة", headers "السيارة", "اللوحة", "الحالة".
2. Click "+ سيارة". Assert: modal "سيارة جديدة" with field "الاسم *" (placeholder "سيارة التوزيع 1"), "اللوحة", checkbox "تعمل" checked, and buttons "إلغاء", "حفظ".
3. Fill "الاسم *" with `سيارة QA-<runId>` and "اللوحة" with `QA-<runId>`.
4. Click "حفظ". Assert: modal closes; table row `سيارة QA-<runId>` shows plate `QA-<runId>` and badge "تعمل".
5. Click "تعديل" in that row. Assert: modal "تعديل سيارة" is prefilled.
6. Change name to `سيارة QA-<runId> معدلة`, untick "تعمل", click "حفظ".
7. Assert: row shows the new name and badge "موقوفة".

### TC-03: Price list modal (cancel)
1. Click "أسعار توريد الامتياز", then "+ قائمة أسعار". Assert: modal "قائمة أسعار جديدة" with "الاسم", "تسري على" (option "كل شركات الامتياز (عامة)"), "تسري من", checkbox "سارية".
2. Assert: button "حفظ" is disabled while "الاسم" is empty.
3. Fill "الاسم" `قائمة QA-<runId>`; assert "حفظ" becomes enabled.
4. Click "إلغاء". Assert: modal closes and no row named `قائمة QA-<runId>` exists.

### TC-04: Receive price setting (sync 2026-11-29)
1. Open tab "مراحل الاعتماد". Assert: section "سعر الاستلام من المورّد في الفرع" with three radios: "لا يُعدَّل", "يُعتمد فورًا", "يحتاج اعتمادًا" (default "يحتاج اعتمادًا").
2. With "يحتاج اعتمادًا" selected, assert the tolerance input (aria-label "نسبة التسامح") is visible; type letters and a dot and assert only digits are kept (max 100).
3. Select "يُعتمد فورًا". Assert: the tolerance input is hidden.
4. Select "يحتاج اعتمادًا" again, set tolerance 0 and click "حفظ". Assert: "حُفظ ✓" and PUT /admin/supply/flow returns receivePrice {mode: "APPROVAL", tolerancePct: 0}.
5. Reload. Assert: the saved choice is kept. (Restore the original value if you changed it.)

## Assertions
- [ ] Receive price mode and tolerance save and reload correctly
- [ ] Vehicle is created, edited and shown as "موقوفة"
- [ ] Flow save shows "حُفظ ✓"
- [ ] Price list modal save is gated by non-empty name
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Each tab; vehicle modal; vehicle row after edit.

## Pass criteria
All assertions hold; no vehicle or list is deleted (no delete action exists).
