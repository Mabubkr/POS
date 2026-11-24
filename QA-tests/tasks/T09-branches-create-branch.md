# T09-branches-create-branch: Create and edit a branch

| Field | Value |
|---|---|
| Route | `/branches` |
| Source | `dashboard/app/branches/page.tsx` |
| Flow | Create branch via modal, find it, edit it |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 18 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Code: QA9<runId-digits> (max 20 chars, auto upper-cased), e.g. QA-BR-<runId>
- Name: فرع QA-<runId>
- English name: QA-<runId> Branch
- City: الرياض; District: العليا; Street: شارع التحلية
- Building number: 1234; Postal code: 12345
- Short address: الرياض - العليا - QA-<runId>
- Edited name: فرع QA-<runId> معدّل

## Steps
### TC-01: Create branch
1. Navigate to http://localhost:3001/branches.
2. Assert: title "الفروع والأجهزة" and the tab "الفروع" with a count are visible.
3. Click "+ فرع جديد".
4. Assert: the modal "فرع جديد" opens with ownership "مملوك 100%" selected.
5. Fill "كود الفرع" with "QA-BR-<runId>".
6. Fill "اسم الفرع" with "فرع QA-<runId>" and "بالإنجليزية" with "QA-<runId> Branch".
7. Keep the status "نشط", the region "بدون منطقة" and the country "السعودية (SAR)".
8. Fill "العنوان المختصر (يظهر في رأس الفاتورة)" with "الرياض - العليا - QA-<runId>".
9. Fill "المدينة" with "الرياض", "الحي" with "العليا", "الشارع" with "شارع التحلية", "رقم المبنى (4 أرقام)" with "1234", "الرمز البريدي (5 أرقام)" with "12345".
10. Click "حفظ".
11. Assert: POST /admin/branches returns 2xx and the modal closes.
12. Type "QA-<runId>" in the search input "بحث".
13. Assert: exactly one row with name "فرع QA-<runId>", code "QA-BR-<runId>", city "الرياض", ownership "مملوك", status badge "نشط" and devices text "لا أجهزة" is shown.
14. Assert: the row shows no warning "العنوان الوطني ناقص (مطلوب في الفاتورة)".

### TC-02: Edit the created branch
1. Click "تعديل" on the row "فرع QA-<runId>".
2. Assert: the modal title is "تعديل الفرع QA-BR-<runId>", the code field is disabled and its label reads "كود الفرع (ثابت)".
3. Replace "اسم الفرع" with "فرع QA-<runId> معدّل".
4. Select the status "موقوف مؤقتًا".
5. Click "حفظ".
6. Assert: PUT /admin/branches/<id> returns 2xx and the modal closes.
7. Assert: the row now shows "فرع QA-<runId> معدّل" with badge "موقوف مؤقتًا".
8. Select the status filter "موقوف مؤقتًا" and assert the row stays visible; select "كل الحالات".

## Assertions
- [ ] Branch created with the exact code and name
- [ ] Code is locked after saving
- [ ] Edit persists name and status
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T09-create-modal-filled.png
- T09-row-after-create.png
- T09-row-after-edit.png

## Pass criteria
The branch appears in the list and the edit persists. The branch is left in place (no delete action exists on this page).
