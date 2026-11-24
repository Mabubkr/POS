# T25-demo-signup-happy: Public demo signup creates a trial account

| Field | Value |
|---|---|
| Route | `/demo` |
| Source | `dashboard/app/demo/page.tsx` |
| Flow | Fill the whole demo form, submit, land signed in on home |
| Requires auth | no |
| Required role | anonymous |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Dev server running; browser session signed out (clear local storage).
- Demo signup enabled on the API (GET /api/v1/public/demo returns enabled true). If disabled, the banner "التسجيل متوقف حاليًا. تواصل معنا مباشرة." shows and the submit button is disabled: record as blocked.

## Test data
- Company: `QA-<runId> مطعم الصباح`
- Name: `QA-<runId> أحمد علي`
- Phone: `0500000000`
- Email: `qa-<runId>@example.test`
- Password: `QaDemo#2026x`
- Business type: "مطعم"; branches: `2`; city: `الرياض`
- Notes: `QA-<runId> المخزون وتعدد الفروع`

## Steps
### TC-01: Page content
1. Navigate to http://localhost:3001/demo (no sign-in).
2. Assert: browser tab title is "جرّب النظام مجانًا".
3. Assert: heading "جرّب نظام نقاط البيع على منشأة تجريبية جاهزة" and the four points "كاشير يعمل دون إنترنت", "المخزون والتكلفة تلقائيًا", "كل الفروع في لوحة واحدة", "فوترة إلكترونية" are visible.
4. Assert: form heading "افتح نسختك التجريبية"; links "سجّل الدخول" (-> /login) and "الصفحة الرئيسية" (-> /).
5. Assert: "ابدأ التجربة الآن" is disabled (consent not checked).

### TC-02: Submit
1. Fill "اسم المنشأة *", "اسمك *", "الجوال *", "البريد الإلكتروني * (للدخول)", "كلمة المرور * (8 أحرف على الأقل)" with the test data.
2. Select "مطعم" in "النشاط"; type `2` in "عدد الفروع"; type "الرياض" in "المدينة"; fill the notes textarea.
3. Check "أوافق على أن يتواصل معي فريق المبيعات بخصوص النسخة التجريبية".
4. Assert: "ابدأ التجربة الآن" is enabled.
5. Click "ابدأ التجربة الآن".
6. Assert: the button briefly shows "جارٍ فتح نسختك…".
7. Assert: POST /api/v1/public/demo returns 2xx, then GET /api/v1/auth/me returns 200.
8. Assert: browser redirects to http://localhost:3001/ and the session belongs to company "QA-<runId> مطعم الصباح" (demo company).

## Assertions
- [ ] Submit disabled until consent checked
- [ ] Redirect to home as the new user
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Filled form
- Landing page after signup

## Pass criteria
All TCs pass. Created company is a demo trial account (data created, left for cleanup by the environment reset).
