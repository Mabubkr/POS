# T03-login-success: Login with valid credentials

| Field | Value |
|---|---|
| Route | `/login` |
| Source | `dashboard/app/login/page.tsx` |
| Flow | Happy path sign-in |
| Requires auth | no |
| Required role | anonymous |
| Destructive | no |
| Estimated steps | 9 |

## Preconditions
- No active session (clear localStorage / cookies first).
- Credentials for role admin are resolved from QA-tests/.qa-catalog/auth.local.json (never written in this file).
- The admin account has no mustChangePassword flag and no pending two-factor setup.

## Test data
- Email: admin email from auth.local.json
- Password: admin password from auth.local.json
- Run marker: QA-<runId>

## Steps
### TC-01: Page elements
1. Navigate to http://localhost:3001/login.
2. Assert: heading "تسجيل الدخول" and the text "لوحة تحكم نظام نقاط البيع" are visible.
3. Assert: the fields "البريد الإلكتروني" (type=email) and "كلمة المرور" (type=password) are visible and both are required.
4. Assert: the button "دخول" is enabled.
5. Assert: the link "→ الصفحة الرئيسية" points to "/" and the link "جرّب مجانًا" points to "/demo".
6. Assert: the text "نسيت كلمة المرور؟ اطلب من مدير النظام في منشأتك تعيينها." is visible.

### TC-02: Sign in
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) by typing the email in "البريد الإلكتروني", the password in "كلمة المرور" and clicking "دخول".
2. Assert: the request POST /auth/login returns 200.
3. Assert: the browser is redirected to http://localhost:3001/ and the title "لوحة القيادة" is visible.
4. Assert: no element with class "error-box" is visible.

### TC-03: Already signed in (sync 2026-11-29)
1. With the session from TC-02 still saved, navigate to http://localhost:3001/login.
2. Assert: the page calls GET /auth/me (200) and the browser is redirected to "/" without showing the login form for long.

## Assertions
- [ ] Visiting /login with a valid session redirects to /
- [ ] Login form elements match the source labels
- [ ] Successful login redirects to /
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T03-login-form.png
- T03-after-login.png

## Pass criteria
Redirect to "/" occurs after valid credentials.
