# T69-platform-login-form: Platform admin login page and invalid credentials

| Field | Value |
|---|---|
| Route | `/platform/login` |
| Source | `dashboard/app/platform/login/page.tsx` |
| Flow | Verify form, submit invalid credentials, verify error and stay on page |
| Requires auth | no |
| Required role | anonymous for public pages |
| Destructive | no |
| Estimated steps | 12 |

## Preconditions
- Fresh browser context with no platform token (clear localStorage / cookies).
- Dev URL http://localhost:3001, API http://localhost:3000/api/v1.

## Test data
- Invalid email: `qa-<runId>@example.invalid`
- Invalid password: `QA-<runId>-not-a-real-password`

## Steps
### TC-01: Form elements
1. Navigate to `http://localhost:3001/platform/login`.
2. Assert: the document title is `دخول إدارة المنصة`.
3. Assert: heading `إدارة المنصة` and text starting `لمالك النظام فقط: إدارة الشركات المشتركة وباقاتها.` are visible.
4. Assert: a link `صفحة الدخول العادية` points to `/login`.
5. Assert: field `البريد الإلكتروني` (type email, required, focused on load) and field `كلمة المرور` (type password, required) exist.
6. Assert: submit button `دخول` is enabled.

### TC-02: Invalid credentials
1. Fill `البريد الإلكتروني` with `qa-<runId>@example.invalid` and `كلمة المرور` with `QA-<runId>-not-a-real-password`.
2. Click `دخول`.
3. Assert: a request `POST /api/v1/platform/auth/login` (or the platform auth path used by the page) returns 4xx (expected failure).
4. Assert: an error box is displayed above the button and the URL remains `/platform/login`.
5. Assert: the button label returns to `دخول` and is enabled.
6. Assert: no platform token is stored (navigating to `/platform` redirects back to `/platform/login`).

### TC-03: Browser validation
1. Reload `/platform/login`, leave both fields empty and click `دخول`.
2. Assert: no request is sent (native required validation blocks submit).
3. Click the link `صفحة الدخول العادية`.
4. Assert: the URL becomes `http://localhost:3001/login`.

## Assertions
- [ ] Form labels and texts exact
- [ ] Invalid credentials show an error without redirect
- [ ] Empty submit is blocked client-side
- [ ] No console errors other than the expected failed login response
- [ ] No failed network requests except expected

## Screenshots required
- `T69-01-login-form.png` after TC-01
- `T69-02-login-error.png` after TC-02 step 4

## Pass criteria
Invalid login never navigates away and shows an error; the form behaves as described.
