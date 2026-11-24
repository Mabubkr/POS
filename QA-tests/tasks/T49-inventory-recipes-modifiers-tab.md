# T49-inventory-recipes-modifiers-tab: Modifier recipes (add vs replace) and cancel paths

| Field | Value |
|---|---|
| Route | `/inventory/recipes` |
| Source | `dashboard/app/inventory/recipes/page.tsx` |
| Flow | Modifier tab, add a fixed-quantity line, replace mode, cancel |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 22 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- A modifier `QA-<runId> شوت إضافي` in a modifier group `QA-<runId> إضافات` exists (created from المنيو ← الإضافات) with no recipe.
- T42 completed: items `QA-<runId> حليب` and `QA-<runId> أكياس` exist.

## Test data
- Add line: item `QA-<runId> حليب`, method "يُضاف بكمية ثابتة", quantity 18.
- Replace line: item `QA-<runId> أكياس`, method "يستبدل مكوّنًا في وصفة المنتج", replaces `QA-<runId> حليب`.

## Steps
### TC-01: Modifier tab content
1. Navigate to http://localhost:3001/inventory/recipes and click tab "وصفات الإضافات".
2. Assert: the text starting "وصفة الإضافة تُخصم مع كل مرة تُختار فيها مع منتج." is visible.
3. Assert: table headers الإضافة, المجموعة, السعر (قبل الضريبة), ما يُخصم من المخزون, التكلفة, نسبة التكلفة.
4. Click "بدون وصفة (M)".
5. Assert: the row `QA-<runId> شوت إضافي` with group `QA-<runId> إضافات` shows "—" and the button "إضافة وصفة".

### TC-02: Add a fixed-quantity modifier recipe
1. Click "إضافة وصفة" on that row.
2. Assert: modal title "وصفة الإضافة — QA-<runId> إضافات: QA-<runId> شوت إضافي"; headers الصنف المخصوم, الطريقة, الكمية / المكوّن المستبدَل.
3. Click "+ سطر".
4. Select item `QA-<runId> حليب`.
5. Assert: the method select defaults to "يُضاف بكمية ثابتة" and the unit "مل" appears next to the quantity input.
6. Enter 18 and click "حفظ".
7. Assert: PUT /admin/inventory/modifier-recipes/<modifierId> returns 200; the row shows "QA-<runId> حليب 18 مل" under "ما يُخصم من المخزون" and the button reads "تعديل".

### TC-03: Replace mode and cancel
1. Click "تعديل" on the row, click "+ سطر", select `QA-<runId> أكياس`.
2. Change the method of the new line to "يستبدل مكوّنًا في وصفة المنتج".
3. Assert: the third cell shows a select with the placeholder option "— المكوّن الذي يحل محله —" which does not list `QA-<runId> أكياس` itself.
4. Select `QA-<runId> حليب` in that select.
5. Assert: the note "عند «يستبدل»: إن لم تحتوِ وصفة المنتج على المكوّن المستبدَل فلا يُخصم شيء لهذا السطر." is visible.
6. Click "إلغاء".
7. Assert: no PUT request was sent and the row still shows only "QA-<runId> حليب 18 مل".

## Assertions
- [ ] Modifier row listed under "بدون وصفة" then updated after save
- [ ] Replace mode exposes the replaced-ingredient select
- [ ] Cancel persists nothing
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T49-01-modifier-tab.png
- T49-02-modifier-recipe-modal.png

## Pass criteria
Modifier recipe equals "QA-<runId> حليب 18 مل" after the run.
