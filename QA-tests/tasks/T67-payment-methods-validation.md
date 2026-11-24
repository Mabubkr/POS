# T67-payment-methods-validation: Payment method form validation

| Field | Value |
|---|---|
| Route | `/payment-methods` |
| Source | `dashboard/app/payment-methods/page.tsx` |
| Flow | Submit invalid code and empty name, verify messages |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 12 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Invalid code 1: empty
- Invalid code 2: `QA <runId>` (contains a space)
- Invalid code 3: `QA123456789012345678901` (21 chars, over the 20 limit)
- Valid code: `QAVAL1`
- Name length probe: 40 characters of `ا`

## Steps
### TC-01: Invalid codes
1. Navigate to `http://localhost:3001/payment-methods` and click `+ طريقة دفع`.
2. Fill `الاسم في الكاشير والإيصال *` with `QA-<runId> val`.
3. Leave `الكود *` empty and click `حفظ`.
4. Assert: the footer error is `الكود حروف إنجليزية وأرقام (مثل MADA)` and no POST is sent.
5. Type `QA <runId>` into the code field and click `حفظ`.
6. Assert: the same error `الكود حروف إنجليزية وأرقام (مثل MADA)` appears.
7. Replace the code with `QA123456789012345678901` and click `حفظ`.
8. Assert: the same error appears (limit 20 chars).

### TC-02: Missing name
1. Set code `QAVAL1` and clear the name field.
2. Click `حفظ`.
3. Assert: the footer error is `الاسم مطلوب` and no POST is sent.

### TC-03: Name max length
1. Type 40 characters of `ا` into the name field.
2. Assert: the field value length is 30 (maxLength).
3. Click `إلغاء`.
4. Assert: the dialog closes and no row with code `QAVAL1` exists.

## Assertions
- [ ] Code error message exact for empty, space and over-length
- [ ] `الاسم مطلوب` exact
- [ ] Name limited to 30 characters
- [ ] No POST requests are sent
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- `T67-01-code-error.png` after TC-01 step 4
- `T67-02-name-error.png` after TC-02 step 3

## Pass criteria
All three validation behaviours match and no record is created.
