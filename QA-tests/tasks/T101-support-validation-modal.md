# T101-support-validation-modal: New-ticket modal validation and cancel

| Field | Value |
|---|---|
| Route | `/support` |
| Source | `dashboard/app/support/page.tsx` |
| Flow | Submit button gating by length limits, cancel, Escape, empty states |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 18 |

## Preconditions
- Role admin account available.

## Test data
- Short subject: QA3 (3 chars)
- Valid subject: QA-<runId> عنوان
- Short body: ABCD (4 chars)
- Valid body: ABCDE (5 chars)

## Steps
### TC-01: Submit button gating
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/support.
3. Click "+ تذكرة جديدة".
4. Assert: the "إرسال" button in the modal footer is disabled (empty fields).
5. Type "QA3" in العنوان and "ABCDE" in التفاصيل. Assert: "إرسال" stays disabled (subject under 4 characters).
6. Replace العنوان with the Valid subject and replace التفاصيل with "ABCD". Assert: "إرسال" stays disabled (body under 5 characters).
7. Replace التفاصيل with "ABCDE". Assert: "إرسال" is enabled.
8. Replace العنوان with "    " (4 spaces). Assert: "إرسال" is disabled (whitespace is trimmed).
9. Assert: the Category dropdown lists exactly: سؤال, مشكلة, طلب ميزة أو تعديل, الاشتراك والفواتير; the Priority dropdown lists: منخفضة, عادية, مرتفعة (تعطّل العمل).

### TC-02: Cancel paths create nothing
1. Fill العنوان with the Valid subject and click "إلغاء". Assert: modal closes and no POST to /support/tickets is sent.
2. Click "+ تذكرة جديدة" again. Assert: the fields are reset (العنوان and التفاصيل empty).
3. Press Escape. Assert: the modal closes.
4. Assert: no ticket with the text "QA-<runId>" exists in the list.

### TC-03: Reply box gating
1. If the list contains at least one ticket, click the first ticket.
2. Assert: the "إرسال" button in the reply box is disabled while the textarea is empty.
3. Type "   " (spaces). Assert: it stays disabled.
4. If the list is empty instead, assert the texts "لا تذاكر بعد." and "تظهر المحادثة هنا" are visible and the link "دليل الاستخدام" points to /guide.

## Assertions
- [ ] Submit enabled only when subject trimmed length >= 4 and body trimmed length >= 5
- [ ] Cancel and Escape create no ticket
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- 01-submit-disabled.png
- 02-submit-enabled.png
- 03-after-cancel.png

## Pass criteria
Button states match the limits exactly and no ticket is created.
