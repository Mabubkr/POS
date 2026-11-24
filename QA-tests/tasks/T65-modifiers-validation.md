# T65-modifiers-validation: Modifier group form validation

| Field | Value |
|---|---|
| Route | `/modifiers` |
| Source | `dashboard/app/modifiers/page.tsx` |
| Flow | Submit invalid forms and verify messages, remove option row |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 12 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Name: `QA-<runId> validation`
- Option name: `QA-<runId> opt`

## Steps
### TC-01: Missing group name
1. Navigate to `http://localhost:3001/modifiers` and click `+ مجموعة جديدة`.
2. Leave `اسم المجموعة *` empty, fill option row 1 name with `QA-<runId> opt`.
3. Click `حفظ`.
4. Assert: the dialog footer shows the error `اسم المجموعة مطلوب`.
5. Assert: no `POST /admin/menu/modifier-groups` request is sent and the dialog stays open.

### TC-02: No options
1. Fill `اسم المجموعة *` with `QA-<runId> validation`.
2. Clear option row 1 name (leave blank) and click `حفظ`.
3. Assert: the error `أضف خيارًا واحدًا على الأقل` appears and no request is sent.
4. Click the `✕` (aria-label `حذف`) button on row 1.
5. Assert: the option table body has no rows.
6. Click `حفظ`.
7. Assert: the error `أضف خيارًا واحدًا على الأقل` is shown again.

### TC-03: Add row and cancel
1. Click `+ خيار`.
2. Assert: one new empty row with price `0` appears.
3. Click `إلغاء`.
4. Assert: the dialog closes and no group named `QA-<runId> validation` is listed.

## Assertions
- [ ] `اسم المجموعة مطلوب` shown for empty name
- [ ] `أضف خيارًا واحدًا على الأقل` shown for blank or zero options
- [ ] No network write requests on invalid submit
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- `T65-01-name-required.png` after TC-01 step 4
- `T65-02-options-required.png` after TC-02 step 7

## Pass criteria
Both validation messages appear exactly and nothing is persisted.
