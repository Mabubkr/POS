# T100-support-create-ticket: Create a support ticket and reply

| Field | Value |
|---|---|
| Route | `/support` |
| Source | `dashboard/app/support/page.tsx` |
| Flow | Open new-ticket modal, submit, view thread, send reply |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Dev server at http://localhost:3001, API at http://localhost:3000/api/v1 running.
- Role admin account available.

## Test data
- runId: QA-<runId> (generated once per run)
- Category: مشكلة
- Priority: مرتفعة (تعطّل العمل)
- Subject: QA-<runId> جهاز كاشير لا يرسل المبيعات
- Body: QA-<runId> اختبار آلي: لا تُرسل المبيعات من الجهاز منذ الصباح.
- Reply: QA-<runId> رد إضافي من العميل

## Steps
### TC-01: Open page and create ticket
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/support.
3. Assert: page title "الدعم الفني" and button "+ تذكرة جديدة" are visible.
4. Click "+ تذكرة جديدة".
5. Assert: modal titled "تذكرة دعم جديدة" opens with fields النوع, الأهمية, العنوان, التفاصيل; the default النوع is "سؤال" and الأهمية is "عادية".
6. Select النوع = "مشكلة" and الأهمية = "مرتفعة (تعطّل العمل)".
7. Type the Subject into العنوان and the Body into التفاصيل.
8. Click "إرسال" in the modal footer.
9. Assert: modal closes, POST http://localhost:3000/api/v1/support/tickets returns 2xx.
10. Assert: the ticket list contains an item with the Subject text, a badge "جديدة" and the category "مشكلة".
11. Assert: the right pane shows the subject as heading, the first message body equals the Body, and the text "فُتحت" is visible.

### TC-02: Reply on the ticket
1. Type the Reply text into the textarea with placeholder "اكتب ردك أو أي تفاصيل إضافية…".
2. Click "إرسال" in the reply box.
3. Assert: POST /support/tickets/{id}/reply returns 2xx and the textarea is empty afterwards.
4. Assert: the thread shows a second message with the Reply text.
5. Assert: the close box "انحلّت المشكلة؟ قيّم الخدمة وأغلق التذكرة:" is not shown while the status is "جديدة".

## Assertions
- [ ] New ticket appears in the list with its subject and badge "جديدة"
- [ ] Thread shows both the original body and the reply
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- 01-new-ticket-modal-filled.png
- 02-ticket-thread-after-create.png
- 03-thread-after-reply.png

## Pass criteria
All assertions hold in TC-01 and TC-02 and no unexpected console or network errors occur.
