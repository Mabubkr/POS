# T07-account-sessions-and-plan: Sessions, two-factor and plan cards

| Field | Value |
|---|---|
| Route | `/account` |
| Source | `dashboard/app/account/page.tsx` |
| Flow | Cancel path of logout-all confirm, plan card, 2FA card |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 9 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Run marker: QA-<runId>. No records are created.

## Steps
### TC-01: Sessions card, cancel confirm
1. Navigate to http://localhost:3001/account.
2. Assert: the text "إن نسيت تسجيل الخروج من جهاز آخر، أو تشك أن أحدًا عرف كلمة مرورك، أخرج كل الأجهزة الأخرى من هنا." is visible.
3. Register a dialog handler that dismisses (cancels) the next confirm dialog.
4. Click "تسجيل الخروج من الأجهزة الأخرى".
5. Assert: the dialog text is "تسجيل الخروج من كل الأجهزة والمتصفحات الأخرى؟ ستبقى متصلًا على هذا الجهاز فقط." and it was cancelled.
6. Assert: no POST /auth/logout-all request was sent and no "ok-box" is shown in the sessions card.

### TC-02: Plan card
1. Assert: the heading "باقة المنشأة" is visible with a plan name (or "بدون باقة محددة").
2. Assert: the text "لترقية الباقة أو تمديد الاشتراك تواصل مع مزوّد النظام من صفحة" is visible and the link "الدعم الفني" points to "/support".

### TC-03: Two-factor card
1. Assert: the heading "التحقق الثنائي" is visible.
2. Assert: exactly one of the following is shown: the badge "مفعّل" with the button "إيقاف التحقق الثنائي" (or the text "إلزامي لحسابك في منشأتك"), or the two-factor setup block.
3. If the button "إيقاف التحقق الثنائي" is present: click it, assert the field "كلمة المرور للتأكيد" and the buttons "إيقاف" (disabled) and "إلغاء" appear, then click "إلغاء" and assert the field disappears.

## Assertions
- [ ] Cancelling the confirm sends no request
- [ ] Plan and 2FA cards render
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T07-sessions-card.png
- T07-plan-card.png

## Pass criteria
No destructive request is sent and all cards render.
