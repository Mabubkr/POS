# T10-branches-validation: Branch, region and franchisee form validation

| Field | Value |
|---|---|
| Route | `/branches` |
| Source | `dashboard/app/branches/page.tsx` |
| Flow | Client-side validation messages in the three modals |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 24 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Run marker: QA-<runId>
- Valid name used to isolate each rule: فرع QA-<runId>
- Invalid tax values: 51 and abc (letters are stripped by the input, leaving an empty value)

## Steps
### TC-01: Branch modal rules
1. Navigate to http://localhost:3001/branches and click "+ فرع جديد".
2. Click "حفظ" with all fields empty.
3. Assert: the error "اسم الفرع مطلوب" is visible in the modal footer and no POST /admin/branches is sent.
4. Fill "اسم الفرع" with "فرع QA-<runId>", then choose the ownership card "امتياز تجاري".
5. Assert: the field "شركة الامتياز *" appears with the option "— اختر —".
6. Click "حفظ".
7. Assert: the error "اختر شركة الامتياز" is visible and no POST is sent.
8. Choose the ownership card "مملوك 100%", type "51" in "نسبة الضريبة %" and click "حفظ".
9. Assert: the error "نسبة الضريبة بين 0 و50%" is visible.
10. Assert: the input "الرمز البريدي (5 أرقام)" rejects letters and keeps at most 5 digits (type "ab123456" and assert the value is "12345").
11. Click "إلغاء" and assert the modal closes.

### TC-02: Region modal rules
1. Click the tab "المناطق" and click "+ منطقة".
2. Assert: the modal "منطقة جديدة" opens with the level "منطقة" and the checkbox "نشطة" checked.
3. Click "حفظ" with empty fields.
4. Assert: the error "الكود والاسم مطلوبان" is visible and no POST /admin/regions is sent.
5. Type "qa-r-<runId>" in "الكود *" and assert the value becomes upper-case "QA-R-<RUNID>".
6. Click "إلغاء".

### TC-03: Franchisee modal rules
1. Click the tab "شركات الامتياز" and click "+ شركة امتياز".
2. Assert: the modal "شركة امتياز جديدة" opens with the period "شهرية".
3. Click "حفظ" with empty fields.
4. Assert: the error "الكود والاسم القانوني مطلوبان" is visible and no POST /admin/franchisees is sent.
5. Type "12ab34567890123456" in "الرقم الضريبي (15 رقمًا)".
6. Assert: the value contains only digits and has at most 15 characters.
7. Click "إلغاء".

## Assertions
- [ ] "اسم الفرع مطلوب", "اختر شركة الامتياز", "نسبة الضريبة بين 0 و50%", "الكود والاسم مطلوبان", "الكود والاسم القانوني مطلوبان" appear exactly as written
- [ ] No create request is sent during the task
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T10-branch-name-required.png
- T10-region-required.png
- T10-franchisee-required.png

## Pass criteria
Every validation message is displayed and no record is created.
