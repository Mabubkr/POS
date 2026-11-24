# T105-zatca-overview: ZATCA page state, filters and table

| Field | Value |
|---|---|
| Route | `/zatca` |
| Source | `dashboard/app/zatca/page.tsx` |
| Flow | Read-only: mode cards, KPIs, status filter, documents table, empty state |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 14 |

## Preconditions
- No onboarding with the tax authority is performed in this task; do not click any mode card, "ربط", "إعادة الربط" or "معالجة الآن".

## Test data
- Status filter options expected: كل الحالات, بانتظار الإرسال, مقبولة, مقبولة بتحذير, مرفوضة, فشل الإرسال

## Steps
### TC-01: Static layout
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/zatca.
3. Assert: page title "الفوترة الإلكترونية (ZATCA)" and button "معالجة الآن" are visible.
4. Assert: card heading "طريقة الإرسال" shows four options: "متوقف", "تحقق محلي", "ربط مباشر", "مزوّد وسيط", with hints "لا تُصدر مستندات إلكترونية", "يُصدر XML والتسلسل ويتحقق محليًا دون إرسال", "نوقّع ونرسل لمنصة فاتورة بأنفسنا — يحتاج ربط كل جهاز برمز OTP", "يرسل المزوّد المعتمد نيابة عنا — يحتاج رابط ومفتاح واجهته". Exactly one is highlighted.
5. Assert: five KPI tiles "فواتير", "إشعارات دائنة", "مقبولة", "بانتظار الإرسال", "مرفوضة / فشل" show integer values.
6. Assert: if no VAT number is configured, the warning "لا يوجد رقم ضريبي للمنشأة — أضفه من صفحة بيانات المنشأة، وإلا ستُرفض كل الفواتير." is visible; otherwise it is absent.

### TC-02: Mode-dependent sections (read only)
1. Read the highlighted mode.
2. If it is "ربط مباشر": Assert headings "بيئة منصة فاتورة" with options "بوابة المطورين", "المحاكاة", "الإنتاج", the note "تغيير البيئة يتطلب إعادة ربط الأجهزة في البيئة الجديدة.", and the card "ربط أجهزة الكاشير بمنصة فاتورة" with table headers الجهاز, الحالة, البيئة, الشهادة حتى, آخر فاتورة, معلّقة. Each device row shows one of "غير مربوط", "ربط غير مكتمل", "مربوط", "فشل الربط".
3. If it is "مزوّد وسيط": Assert fields "رابط واجهة المزوّد (API URL)" and "مفتاح الواجهة (API Key)" and a "حفظ المفتاح" button that is disabled while the key field is empty.
4. Otherwise (متوقف or تحقق محلي): Assert neither "بيئة منصة فاتورة" nor "ربط أجهزة الكاشير بمنصة فاتورة" is shown.

### TC-03: Documents table and filter
1. Assert: table headers الرقم, النوع, الطلب, الفرع / الجهاز, الإجمالي, الضريبة, التاريخ, الحالة and a counter text "<N> مستند" are visible.
2. Assert: the status filter options equal the list in Test data.
3. Select "مرفوضة". Assert: GET /admin/zatca/documents?page=1&status=REJECTED is sent; every visible row has the badge "مرفوضة" or the table shows "لا توجد مستندات بعد — تُصدر تلقائيًا مع كل طلب مدفوع".
4. Select "كل الحالات". Assert: the request has no status parameter.
5. If any row exists: Assert each row has an "XML" button; rows with status مرفوضة, فشل الإرسال or مقبولة بتحذير also have "إعادة" (do not click it); a row with "التفاصيل" expands a detail row when clicked and collapses on a second click.
6. If total is above 50: Assert "صفحة 1 من <ceil(total/50)>", "السابق" disabled, "التالي" enabled.

## Assertions
- [ ] Mode cards, KPI tiles and documents table render with exact Arabic labels
- [ ] Status filter sends the status query parameter
- [ ] No mode change or onboarding request was sent (no PUT /admin/zatca/settings, no POST onboard or run)
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- 01-zatca-top.png
- 02-documents-table.png
- 03-filter-rejected.png

## Pass criteria
All elements render verbatim for the current mode and no write request is issued.
