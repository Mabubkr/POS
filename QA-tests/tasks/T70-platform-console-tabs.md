# T70-platform-console-tabs: Platform console tabs, redirect guard and password dialog

| Field | Value |
|---|---|
| Route | `/platform` |
| Source | `dashboard/app/platform/page.tsx` |
| Flow | Verify unauthenticated redirect, signed-in header, tab switching and password dialog cancel |
| Requires auth | yes |
| Required role | platform-admin |
| Destructive | no |
| Estimated steps | 18 |

## Preconditions
- The platform-admin account has completed first-login setup (no forced temporary-password change and 2FA already enabled); otherwise the console shows `غيّر كلمة المرور المؤقتة` or `فعّل التحقق الثنائي للمتابعة` and TC-02 onwards is blocked.
- Dev URL http://localhost:3001.

## Test data
- Password dialog probe: current `x`, new `short` (5 characters, below the 10 minimum). No real password is entered.

## Steps
### TC-01: Redirect when signed out
1. In a fresh context with no platform token open `http://localhost:3001/platform`.
2. Assert: the browser is redirected to `/platform/login`.

### TC-02: Console header and tabs
1. Sign in as role platform-admin (resolved from QA-tests/.qa-catalog/auth.local.json) and navigate to `http://localhost:3001/platform`.
2. Assert: document title `إدارة المنصة`.
3. Assert: header shows `إدارة المنصة`, `الشركات والاشتراكات والدعم`, the admin name with role label, a button `كلمة المرور` and a logout button (aria-label `تسجيل الخروج`).
4. Assert: the nav (aria-label `أقسام المنصة`) contains tabs `نظرة عامة`, `الشركات`, `موارد الخادم`, `الأخطاء`, `الباقات`; and, depending on abilities, `طلبات الديمو`, `رسائل التواصل`, `الدعم الفني`, `فريق المنصة`.
5. Assert: the tab `نظرة عامة` has `aria-current="page"`.
6. Click tab `الشركات`.
7. Assert: the URL becomes `/platform?tab=companies` and the tab has `aria-current="page"`.
8. Click tab `الباقات`, then `الأخطاء`, then `موارد الخادم`.
9. Assert: for each click the URL query `tab` is `plans`, `errors`, `resources` respectively and the content area renders without an error page.
10. Navigate to `/platform?tab=does-not-exist`.
11. Assert: the tab `نظرة عامة` is the active one (fallback).

### TC-03: Password dialog validation and cancel
1. Click `كلمة المرور`.
2. Assert: dialog `تغيير كلمة مرور حسابك في المنصة` opens with fields `كلمة المرور الحالية` and `الجديدة (10 أحرف على الأقل)`.
3. Assert: the button `تغيير` is disabled.
4. Type `x` in the current field and `short` in the new field.
5. Assert: `تغيير` stays disabled (new password shorter than 10).
6. Click `إلغاء`.
7. Assert: the dialog closes and no `PUT /me/password` request is sent.

### TC-04: Logout button presence
1. Assert: the logout button has title `تسجيل الخروج`. Do not click it in this task.

## Assertions
- [ ] Unauthenticated access redirects to `/platform/login`
- [ ] Header and tabs render with exact Arabic labels
- [ ] Tab clicks update `?tab=` and `aria-current`
- [ ] Unknown tab falls back to overview
- [ ] Password change is blocked below 10 characters and cancel sends nothing
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- `T70-01-console-overview.png` after TC-02 step 5
- `T70-02-tab-plans.png` after TC-02 step 9
- `T70-03-password-dialog.png` after TC-03 step 5

## Pass criteria
All tabs switch correctly, the password dialog cannot submit invalid input, and no data is modified.
