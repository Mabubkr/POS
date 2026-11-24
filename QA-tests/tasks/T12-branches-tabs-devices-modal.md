# T12-branches-tabs-devices-modal: Tabs, filters and devices modal

| Field | Value |
|---|---|
| Route | `/branches` |
| Source | `dashboard/app/branches/page.tsx` |
| Flow | Tabs, list filters, devices/tables modal (cancel paths), ownership modal |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- At least one branch exists (for example the one from T09, name "فرع QA-<runId>").

## Test data
- Search text with no match: QA-<runId>-zzz

## Steps
### TC-01: Tabs and filters
1. Navigate to http://localhost:3001/branches.
2. Assert: the tabs "الفروع", "المستودعات والمصانع", "المناطق", "شركات الامتياز" are visible, each with a count in parentheses.
3. Assert: the table headers "الكود", "الفرع", "المنطقة", "الملكية", "الأجهزة", "الحالة" are visible.
4. Assert: the select "المنطقة" has the options "كل المناطق" and "بدون منطقة"; the select "الملكية" has "المملوكة والامتياز", "مملوك", "امتياز"; the select "الحالة" has "كل الحالات", "نشط", "موقوف مؤقتًا", "مغلق".
5. Type "QA-<runId>-zzz" in "بحث".
6. Assert: the row "لا توجد فروع مطابقة" is visible and the counter reads "0 من N".
7. Clear the search input.
8. Click the tab "المستودعات والمصانع".
9. Assert: the button "+ مستودع أو مصنع" is visible and the table shows either site rows or "لا مستودعات بعد. أضف المستودع أو المحمصة، ثم اربط الفروع بها.".
10. Click "+ مستودع أو مصنع".
11. Assert: the modal "مستودع جديد" opens and the field "الاسم *" is visible; click "إلغاء".

### TC-02: Devices modal
1. Click the tab "الفروع" and click "الأجهزة" on the first row.
2. Assert: the modal "أجهزة وطاولات <branch name>" opens with the headings "الأجهزة" and "الطاولات (N)" and the buttons "+ جهاز كاشير" and "+ طاولة".
3. Register a dialog handler that dismisses prompts and confirms. If an active device exists, click "إيقاف" and dismiss the confirm.
4. Assert: no DELETE /admin/devices request was sent.
5. Click "+ طاولة" and dismiss the prompt "رقم/اسم الطاولة".
6. Assert: no POST /admin/branches/<id>/tables request was sent.
7. Click "إغلاق" and assert the modal closes.

### TC-03: Ownership modal
1. Click "الملكية" on the first row and assert a modal opens.
2. Press Escape and assert the modal closes without any PUT/POST request.

## Assertions
- [ ] Four tabs and filters render with exact labels
- [ ] Empty-search message shown
- [ ] Devices modal cancel paths send no requests
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T12-branches-list.png
- T12-devices-modal.png

## Pass criteria
All assertions hold and no data is changed.
