# T102-support-session-invalid-link: Support session gateway with missing token

| Field | Value |
|---|---|
| Route | `/support-session` |
| Source | `dashboard/app/support-session/page.tsx` |
| Flow | Open without token, assert failure state; open with ended=1 |
| Requires auth | no |
| Required role | anonymous |
| Destructive | no |
| Estimated steps | 10 |

## Preconditions
- Browser has no saved session (fresh context).

## Test data
- URL A: http://localhost:3001/support-session
- URL B: http://localhost:3001/support-session?ended=1
- URL C: http://localhost:3001/support-session#t=QA-<runId>-invalid-token

## Steps
### TC-01: No token shows failure
1. Navigate to URL A.
2. Assert: heading "تعذّر بدء جلسة الدعم" is visible.
3. Assert: text "الرابط غير صالح أو انتهت صلاحيته. ابدأ الجلسة من جديد من تفاصيل الشركة في لوحة المنصة." is visible.
4. Assert: link "العودة للوحة المنصة" has href /platform.
5. Assert: no request to /auth/me was sent and the page did not redirect to /.

### TC-02: ended=1 shows ended state
1. Navigate to URL B.
2. Assert: heading "انتهت جلسة الدعم الفني" is visible.
3. Assert: text "انتهت مدة إذن المنشأة أو أُلغي، أو أنهيت الجلسة. لا يمكن الدخول مرة أخرى إلا بإذن ساري منها." is visible.
4. Assert: link "العودة للوحة المنصة" has href /platform.

### TC-03: Invalid token is rejected
1. Navigate to URL C.
2. Assert: GET http://localhost:3000/api/v1/auth/me is sent with an Authorization header and returns 401 (expected failure).
3. Assert: heading "تعذّر بدء جلسة الدعم" is visible and the URL hash is empty after load.
4. Assert: no session is stored and the browser stays on /support-session.

## Assertions
- [ ] Failure state shows its heading, message and return link
- [ ] Ended state shows its heading and message
- [ ] Token removed from the address bar
- [ ] No console errors
- [ ] No failed network requests except the expected 401 from /auth/me in TC-03

## Screenshots required
- 01-failed-state.png
- 02-ended-state.png
- 03-invalid-token.png

## Pass criteria
All three states render the exact Arabic texts and no session is created.
