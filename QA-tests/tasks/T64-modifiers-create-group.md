# T64-modifiers-create-group: Create and edit a modifier group

| Field | Value |
|---|---|
| Route | `/modifiers` |
| Source | `dashboard/app/modifiers/page.tsx` |
| Flow | Create group with two options, verify card, edit price, cancel path |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 22 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Group name: `QA-<runId> حجم`
- Group name English: `QA-<runId> Size`
- Min select: `1`, Max select: `2`
- Option 1: name `QA-<runId> وسط`, English `Medium`, price `0`
- Option 2: name `QA-<runId> كبير`, English `Large`, price `3.50`
- Edited price of option 2: `4.25`

## Steps
### TC-01: Page layout
1. Navigate to `http://localhost:3001/modifiers`.
2. Assert: page title `الإضافات` and button `+ مجموعة جديدة` are visible.
3. Assert: the text `مجموعة الإضافات مثل "الحجم" أو "الصوص" أو "بدون". تُربط بالمنتجات من صفحة المنتجات.` is visible.
4. Assert: either group cards are listed or the text `لا توجد مجموعات بعد` is shown.

### TC-02: Create the group
1. Click `+ مجموعة جديدة`.
2. Assert: a dialog titled `مجموعة إضافات جديدة` opens with min `0`, max `1`, and one empty option row.
3. Fill `اسم المجموعة *` (placeholder `مثل: الحجم`) with `QA-<runId> حجم`.
4. Fill `بالإنجليزية` with `QA-<runId> Size`.
5. Set `أقل عدد اختيارات (0 = اختياري)` to `1` and `أكبر عدد اختيارات` to `2`.
6. In option row 1 fill name `QA-<runId> وسط`, English `Medium`, price `0`.
7. Click `+ خيار`; assert a second row appears.
8. In row 2 fill name `QA-<runId> كبير`, English `Large`, price `3.50`.
9. Click `حفظ`.
10. Assert: `POST /api/v1/admin/menu/modifier-groups` returns 2xx with body `minSelect:1`, `maxSelect:2`, and modifier prices `0` and `350`.
11. Assert: the dialog closes.
12. Assert: a card with `h2` `QA-<runId> حجم` is listed showing `إلزامي (1) · حتى 2 · مرتبطة بـ 0 منتج`.
13. Assert: the card list has `QA-<runId> وسط` with `مجانًا` and `QA-<runId> كبير` with `+` followed by `3.50` price text (SAR format).

### TC-03: Edit the group
1. On the created card click `تعديل`.
2. Assert: dialog title is `تعديل المجموعة` and fields hold the values from TC-02.
3. Change option 2 price to `4.25` and click `حفظ`.
4. Assert: `PUT /api/v1/admin/menu/modifier-groups/<id>` returns 2xx with option 2 price `425`.
5. Assert: the card now shows `4.25` for `QA-<runId> كبير`.

### TC-04: Cancel path
1. Click `تعديل` on the created card, change the group name to `QA-<runId> temp`.
2. Click `إلغاء`.
3. Assert: the dialog closes and the card heading is still `QA-<runId> حجم`; no PUT request is sent.

## Assertions
- [ ] Group created with min 1, max 2 and two options
- [ ] Price conversion to halalas is correct (350 then 425)
- [ ] Card summary text is exact
- [ ] Cancel discards edits
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- `T64-01-modifiers-list.png` after TC-01
- `T64-02-create-dialog-filled.png` before TC-02 step 9
- `T64-03-group-card.png` after TC-02 step 13

## Pass criteria
The group `QA-<runId> حجم` exists with correct data after the run. Cleanup note: the page has no delete action; leave the QA record in place.
