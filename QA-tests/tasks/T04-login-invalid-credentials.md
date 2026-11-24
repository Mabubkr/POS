# T04-login-invalid-credentials: Login validation and failure states

| Field | Value |
|---|---|
| Route | `/login` |
| Source | `dashboard/app/login/page.tsx` |
| Flow | Validation: empty fields, bad credentials |
| Requires auth | no |
| Required role | anonymous |
| Destructive | no |
| Estimated steps | 10 |

## Preconditions
- No active session (clear localStorage first).

## Test data
- Unknown email: qa-<runId>-nobody@example.test
- Wrong password: QA-<runId>-wrong-pass
- Malformed email: QA-<runId>-not-an-email

## Steps
### TC-01: Empty submit blocked by required fields
1. Navigate to http://localhost:3001/login.
2. Click "دخول" with both fields empty.
3. Assert: no POST /auth/login request is sent and the URL stays /login (HTML5 required validation).

### TC-02: Malformed email
1. Type "QA-<runId>-not-an-email" in "البريد الإلكتروني" and "QA-<runId>-wrong-pass" in "كلمة المرور".
2. Click "دخول".
3. Assert: no POST /auth/login request is sent and the browser reports the email field as invalid.

### TC-03: Wrong credentials
1. Replace the email with "qa-<runId>-nobody@example.test" and keep the password "QA-<runId>-wrong-pass".
2. Click "دخول".
3. Assert: the request POST /auth/login returns a 4xx status (expected failure).
4. Assert: an element with class "error-box" is visible and contains the server error message.
5. Assert: the URL is still /login and the button "دخول" is enabled again (it showed "جارٍ الدخول…" while busy).

## Assertions
- [ ] Required/email validation blocks submission
- [ ] Wrong credentials show an error box and stay on /login
- [ ] No console errors other than the expected failed login
- [ ] No failed network requests except expected (the 4xx POST /auth/login)

## Screenshots required
- T04-error-box.png

## Pass criteria
All three cases behave as described and no session is stored.
