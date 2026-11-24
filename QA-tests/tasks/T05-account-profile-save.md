# T05-account-profile-save: Update profile name and language

| Field | Value |
|---|---|
| Route | `/account` |
| Source | `dashboard/app/account/page.tsx` |
| Flow | Edit name and language, save, restore |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 14 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- New name: QA-<runId> Admin
- Language option: "English (قريبًا)" then back to "العربية"
- Original name: read from the "الاسم" field before editing and restored in TC-03.

## Steps
### TC-01: Page sections
1. Navigate to http://localhost:3001/account.
2. Assert: title "حسابي" and section headings "بياناتي", "كلمة المرور", "التحقق الثنائي", "الجلسات", "باقة المنشأة" are visible.
3. Assert: the fields "البريد الإلكتروني (للدخول)" and "الدور" are disabled.
4. Assert: the text "آخر دخول:" is visible.

### TC-02: Save new name
1. Record the current value of "الاسم" as ORIGINAL_NAME.
2. Replace "الاسم" with "QA-<runId> Admin".
3. Select "English (قريبًا)" in "لغة الواجهة".
4. Assert: the note "نحفظ اختيارك، وتتحول الواجهة للإنجليزية تلقائيًا عند اكتمال الترجمة." is visible.
5. Click "حفظ".
6. Assert: the request PUT /auth/me returns 200.
7. Assert: the message "تم حفظ بياناتك" is visible in an "ok-box".

### TC-03: Restore
1. Select "العربية" in "لغة الواجهة" and set "الاسم" to ORIGINAL_NAME.
2. Click "حفظ".
3. Assert: the message "تم حفظ بياناتك" is visible.
4. Reload the page and assert "الاسم" equals ORIGINAL_NAME.

## Assertions
- [ ] Profile saved with confirmation toast "تم حفظ بياناتك"
- [ ] Original name restored
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T05-account-sections.png
- T05-profile-saved.png

## Pass criteria
Both saves return 200 and show the confirmation message.
