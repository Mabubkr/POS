# T106-zatca-onboard-modal-validation: Device onboarding modal OTP validation (no real onboarding)

| Field | Value |
|---|---|
| Route | `/zatca` |
| Source | `dashboard/app/zatca/page.tsx` |
| Flow | Open onboarding modal, assert OTP gating, cancel without submitting |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 12 |

## Preconditions
- The task never clicks the modal's "ربط" submit button and never changes the mode; if the current mode is not "ربط مباشر" or no device row exists, TC-01 records the condition and ends.

## Test data
- Partial OTP: 12345
- Non-digit input: 12ab34

## Steps
### TC-01: OTP gating
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/zatca.
3. If the card "ربط أجهزة الكاشير بمنصة فاتورة" is absent, Assert: mode is not "ربط مباشر", record "skipped: mode not DIRECT", and stop the task as pass.
4. If the table shows "لا توجد أجهزة كاشير نشطة", Assert that text is visible, record "skipped: no devices", and stop the task as pass.
5. Click the "ربط" (or "إعادة الربط") button of the first device row.
6. Assert: modal title matches "ربط <device name> — <environment label>" where the environment label is one of بوابة المطورين, المحاكاة, الإنتاج.
7. Assert: the explanatory text starting "سيُنشأ مفتاح وطلب شهادة للجهاز" is visible and the field "رمز OTP (6 أرقام)" is focused.
8. Assert: the footer button "ربط" is disabled with an empty field.
9. Type "12ab34". Assert: the field value is "1234" (non-digits stripped) and "ربط" is disabled.
10. Clear and type "12345". Assert: "ربط" is disabled (5 digits).
11. Clear the field and type "999999". Assert: "ربط" is enabled and the field value is "999999". Type "7". Assert: the value remains "999999" (max 6 digits). Do not click "ربط".
12. Click "إلغاء". Assert: modal closes and no POST to /admin/zatca/devices/{id}/onboard was sent.

## Assertions
- [ ] "ربط" enabled only with exactly 6 digits
- [ ] Non-digit characters are stripped
- [ ] No onboarding request sent
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- 01-onboard-modal-empty.png
- 02-onboard-modal-six-digits.png

## Pass criteria
OTP gating works exactly and the modal is cancelled without any onboarding call.
