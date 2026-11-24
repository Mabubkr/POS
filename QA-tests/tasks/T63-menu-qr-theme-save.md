# T63-menu-qr-theme-save: Menu design theme tab save and restore

| Field | Value |
|---|---|
| Route | `/menu-qr` |
| Source | `dashboard/app/menu-qr/page.tsx` (tab content from `dashboard/components/MenuDesign.tsx`) |
| Flow | Change dark mode and footer note, save, verify persistence, restore |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 14 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- Note the current theme (mode and note) before editing so it can be restored in TC-03.

## Test data
- Footer note: `ملاحظة QA-<runId>`.
- Mode: `داكن`.

## Steps
### TC-01: Theme tab defaults
1. Navigate to `http://localhost:3001/menu-qr`.
2. Assert: tab `الهوية` is selected and headings `صورة الغلاف`, `اللون الرئيسي`, `النمط`, `ملاحظة أسفل المنيو` are visible.
3. Assert: the button `حفظ` is disabled (no changes yet).
4. Assert: buttons `فاتح` and `داكن` exist.

### TC-02: Save a change
1. Click `داكن`.
2. Assert: `حفظ` becomes enabled.
3. Fill the textarea (placeholder `مثال: الأسعار شاملة ضريبة القيمة المضافة 15%`) with `ملاحظة QA-<runId>`.
4. Click `حفظ`.
5. Assert: a request `PUT /api/v1/admin/menu-qr/theme` returns 2xx with body containing `"dark":true` and `"note":"ملاحظة QA-<runId>"`.
6. Assert: `حفظ` is disabled again after reload.
7. Reload the page.
8. Assert: `داكن` has class `on` and the textarea value is `ملاحظة QA-<runId>`.
9. Click tab `الفروع ورموز QR`, open the `معاينة` link of an enabled branch.
10. Assert: the public menu footer contains `ملاحظة QA-<runId>` (allow up to 60 seconds for cache).

### TC-03: Restore original theme
1. Return to `/menu-qr`, tab `الهوية`.
2. Click the original mode button (`فاتح` unless noted otherwise) and restore the original note text.
3. Click `حفظ`.
4. Assert: a `PUT /api/v1/admin/menu-qr/theme` request returns 2xx and `حفظ` is disabled.

## Assertions
- [ ] `حفظ` disabled until a change is made
- [ ] Save persists mode and note across reload
- [ ] Original theme restored
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- `T63-01-theme-default.png` after TC-01
- `T63-02-theme-saved.png` after TC-02 step 8

## Pass criteria
Saved values persist after reload and the original values are restored at the end.
