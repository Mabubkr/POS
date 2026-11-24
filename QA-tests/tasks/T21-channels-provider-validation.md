# T21-channels-provider-validation: Provider modal validation, cancel path and empty state

| Field | Value |
|---|---|
| Route | `/channels` |
| Source | `dashboard/app/channels/page.tsx` |
| Flow | Submit provider form with empty name, cancel modal, category filter |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 12 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- Categories exist in the menu.

## Test data
- Cancel-path name: `QA-<runId> مرسول-إلغاء`

## Steps
### TC-01: Empty name is rejected by the server
1. Navigate to http://localhost:3001/channels.
2. Click "+ مزود توصيل".
3. Leave "الاسم *" empty and click "حفظ".
4. Assert: modal stays open; an error box appears in the modal footer (server validation message); no new row is added to the providers table.
5. Assert: the network request POST /api/v1/admin/channels/providers returned a 4xx status (expected failure).

### TC-02: Cancel does not save
1. Type `QA-<runId> مرسول-إلغاء` into "الاسم *".
2. Click "إلغاء".
3. Assert: modal closes.
4. Assert: no row with "QA-<runId> مرسول-إلغاء" exists in the providers table.

### TC-03: Category filter
1. In the price-matrix card open the select whose first option is "كل التصنيفات".
2. Select the first category in the list.
3. Assert: every product row shown belongs to that category (count of rows is less than or equal to the previous count).
4. Select "كل التصنيفات".
5. Assert: the full product list returns.
6. Assert: help text "اترك الخانة فارغة لاستخدام السعر الافتراضي." is visible.

## Assertions
- [ ] Empty-name submit keeps modal open and shows error
- [ ] Cancel adds no record
- [ ] Category filter narrows and restores rows
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Error box in modal
- Filtered matrix

## Pass criteria
All TCs pass; only the expected 4xx from TC-01 appears.
