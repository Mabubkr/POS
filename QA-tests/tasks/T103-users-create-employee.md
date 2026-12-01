# T103-users-create-employee: Create a role and a dashboard employee with temporary password

| Field | Value |
|---|---|
| Route | `/users` |
| Source | `dashboard/app/users/page.tsx` |
| Flow | Create role from template, create employee, read one-time temp password, verify row |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 24 |

## Preconditions
- At least one branch exists.

## Test data
- Role name: QA-<runId>-محاسب
- Employee name: QA-<runId> موظف
- Email: qa-<runId>@example.test
- Code: QA-<runId>-E1 (uppercased by the field). Note (verified 2026-11-24): the saved employee code is shown with the prefix `EMP-` (e.g. `EMP-QA-<runId>-E1`); assert "contains" on the typed code.

## Steps
### TC-01: Create role from template
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/users.
3. Assert: title "الموظفون والصلاحيات", buttons "+ دور" and "+ موظف", table headers الكود, الاسم, الدور, الفروع, يرى في اللوحة, الدخول, الحالة.
4. Click "+ دور". Assert: modal "دور جديد" opens and the text "لا صلاحيات بعد" is visible.
5. Type the Role name into "اسم الدور *".
6. Click the template chip "محاسب".
7. Assert: the Role name field still equals the typed Role name and the text "يدخل لوحة التحكم فقط — يحتاج بريدًا وكلمة مرور، ولا يعمل على الكاشير" is visible.
8. Click "حفظ". Assert: POST /admin/roles returns 2xx, modal closes.
9. Assert: a role card titled with the Role name appears under "الأدوار" with the text "0 موظف".

### TC-02: Create employee with generated temp password
1. Click "+ موظف". Assert: modal "موظف جديد" opens; "نشط" is checked; the radio for the system-generated temporary password is selected.
2. Type the Employee name into "الاسم *" and the Code into the code field.
3. Select الدور = the Role name. Assert: fieldset "الدخول للوحة التحكم" is visible and the PIN field is not.
4. Type the Email into "البريد الإلكتروني".
5. Assert: all branch chips are selected by default; keep them.
6. Click "حفظ".
7. Assert: POST /admin/users returns 2xx and a modal "كلمة المرور المؤقتة" opens.
8. Assert: the modal shows the Employee name, the Email in a read-only field, and a non-empty read-only temporary password field.
9. Click "نسخ". Assert: button text becomes "نُسخت ✓" (if clipboard permission is denied, the text stays "نسخ" and this is recorded, not failed).
10. Click "تم". Assert: modal closes.
11. Assert: the table has a row with the Employee name, the Email beneath it, the Role name, "كل الفروع", the access text "لوحة التحكم", the badge "مؤقتة", and status "نشط".
12. Assert: the role card for the Role name now shows "1 موظف".

### TC-03: Data scope first, then branches (sync 2026-11-29)
1. Click "+ موظف" and choose a role that uses the dashboard (not "مدير النظام").
2. Set "نطاق البيانات في لوحة التحكم" = "فروع شركة امتياز". Assert: under "الفروع التي يعمل بها" the text "اختر شركة الامتياز أولًا لتظهر فروعها" and no branch chips.
3. Choose a franchise company. Assert: only that company's branches appear as chips, all selected, and the label shows "— فروع <company>"; buttons "تحديد الكل" / "إلغاء التحديد" appear when it has more than one branch.
4. Switch to "منطقة وما تحتها (مدير منطقة)" and choose a region. Assert: only branches of that region and its sub-regions appear.
5. Click "إلغاء" (do not save).
6. (API) POST /admin/users with dataScope FRANCHISEE and a branch from outside that company. Assert: 400 "فروع العمل يجب أن تكون من فروع شركة الامتياز المختارة" and no user is created.

## Assertions
- [ ] Branch chips follow the chosen data scope; server rejects out-of-scope branches
- [ ] Role created with template permissions
- [ ] Employee row visible with badge "مؤقتة"
- [ ] Temp password is shown once and not shown after closing
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- 01-role-modal-template.png
- 02-employee-modal-filled.png
- 03-temp-password-modal.png
- 04-users-table-new-row.png

## Pass criteria
Role and employee are created, temp password modal shows once, and the row and role count are correct.
