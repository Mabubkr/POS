# T06-account-password-validation: Password form validation and strength meter

| Field | Value |
|---|---|
| Route | `/account` |
| Source | `dashboard/app/account/page.tsx` |
| Flow | Client-side validation only (no password is submitted) |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 14 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Current password field: QA-<runId>-cur (never submitted)
- Short password: Ab1!xyz (7 chars)
- Weak password: abcdefgh (8 chars, lowercase only)
- Medium password: Abcdefg1 (8 chars)
- Strong password: Qa-RunId-Strong#2026 (>= 12 chars, mixed case, digit, symbol)
- Mismatch confirm: Qa-RunId-Other#2026
- The "تغيير كلمة المرور" button is never clicked in this task.

## Steps
### TC-01: Button disabled until valid
1. Navigate to http://localhost:3001/account.
2. Assert: the button "تغيير كلمة المرور" is disabled.
3. Type "QA-<runId>-cur" in "كلمة المرور الحالية".
4. Assert: the button is still disabled.

### TC-02: Strength meter labels
1. Type "Ab1!xyz" in "كلمة المرور الجديدة".
2. Assert: the meter label "قصيرة" is visible.
3. Replace with "abcdefgh".
4. Assert: the meter label "ضعيفة" is visible.
5. Replace with "Abcdefg1".
6. Assert: the meter label "متوسطة" is visible.
7. Replace with "Qa-RunId-Strong#2026".
8. Assert: the meter label "قوية" is visible.
9. Assert: the hint "8 أحرف على الأقل. الأفضل عبارة طويلة تتذكرها، مع أرقام أو رموز." is visible.

### TC-03: Confirmation mismatch
1. Type "Qa-RunId-Other#2026" in "تأكيد كلمة المرور الجديدة".
2. Assert: the text "كلمتا المرور غير متطابقتين" is visible.
3. Assert: the button "تغيير كلمة المرور" is disabled.
4. Replace the confirmation with "Qa-RunId-Strong#2026".
5. Assert: the mismatch text disappears and the button is enabled.
6. Clear all three password fields (do not click the button).
7. Assert: the button is disabled again.

## Assertions
- [ ] Strength labels match "قصيرة", "ضعيفة", "متوسطة", "قوية"
- [ ] Mismatch message appears and disappears correctly
- [ ] No password request (PUT /auth/me/password) is sent
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T06-strength-strong.png
- T06-mismatch.png

## Pass criteria
Validation behaves as described and the password stays unchanged.
