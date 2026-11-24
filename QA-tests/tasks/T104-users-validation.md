# T104-users-validation: Employee and role form validation messages

| Field | Value |
|---|---|
| Route | `/users` |
| Source | `dashboard/app/users/page.tsx` |
| Flow | Trigger each client-side validation error, then cancel |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 22 |

## Preconditions
- At least one branch and one role with dashboard permissions exist (the role from T103 or any seeded admin-style role).

## Test data
- Name: QA-<runId> تحقق
- Short password: Ab1234 (6 chars)
- Email: qa-<runId>-v@example.test

## Steps
### TC-01: Employee form errors
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/users and click "+ موظف".
3. With empty name click "حفظ". Assert: error "الاسم مطلوب" appears in the modal footer.
4. Type the Name. Deselect every branch chip. Click "حفظ". Assert: error "اختر فرعًا واحدًا على الأقل".
5. Select one branch chip. Select a dashboard-capable role. Keep the temporary-password radio and leave البريد الإلكتروني empty. Click "حفظ". Assert: error "الدخول للوحة التحكم يحتاج بريدًا إلكترونيًا".
6. Select the radio "أكتبها بنفسي", type the Email, type the Short password in "كلمة المرور (8 أحرف على الأقل)". Click "حفظ". Assert: error "كلمة المرور 8 أحرف على الأقل".
7. Set نطاق البيانات في لوحة التحكم = "منطقة وما تحتها (مدير منطقة)", fix the password to Ab123456, leave المنطقة at "— اختر —". Click "حفظ". Assert: error "اختر المنطقة التي يراها المستخدم".
8. Set نطاق البيانات = "فروع شركة امتياز", leave شركة الامتياز at "— اختر —". Click "حفظ". Assert: error "اختر شركة الامتياز التي يراها المستخدم".
9. Assert: no POST /admin/users was sent during steps 3-8.
10. Click "إلغاء". Assert: modal closes.

### TC-02: PIN field behavior
1. Click "+ موظف". Select a role that has a cashier permission such as orders.create (for example one with only cashier permissions, if present). If none exists, record this step as skipped with reason and continue to TC-03.
2. Assert: text "يعمل على الكاشير فقط — يحتاج رمز PIN، ولا يدخل لوحة التحكم" is visible and the PIN field accepts digits only (typing "ab12" yields "12", max 6 characters).
3. Type the Name, keep branches, leave PIN empty, click "حفظ". Assert: error "أدخل رمز PIN — هذا الدور يعمل على الكاشير".
4. Click "إلغاء".

### TC-03: Role form validation
1. Click "+ دور". Click "حفظ" with empty name. Assert: error "اسم الدور مطلوب" and no POST /admin/roles.
2. Check "كل الصلاحيات (مالك / مدير عام)". Assert: the permission group list is hidden. Uncheck it. Assert: the group list is visible again.
3. Click "إلغاء". Assert: modal closes and no role named with QA-<runId> exists in the roles list.

## Assertions
- [ ] Each message above is shown verbatim
- [ ] No employee or role is created
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- 01-name-required.png
- 02-password-length.png
- 03-role-name-required.png

## Pass criteria
Every validation message appears exactly as listed and no create request is sent.
