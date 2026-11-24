# T11-branches-region-franchisee-create: Create a region and a franchisee

| Field | Value |
|---|---|
| Route | `/branches` |
| Source | `dashboard/app/branches/page.tsx` |
| Flow | Create region, create franchisee, verify tables |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 20 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Region: code QA-R-<runId>, name منطقة QA-<runId>, English QA-<runId> Region, level "مدينة", sort order 5
- Franchisee: code QA-FR-<runId>, legal name شركة QA-<runId> للامتياز, English QA-<runId> Franchise Co, VAT 300000000000003, CR 1010000000, contact QA-<runId> Contact, phone 0500000000, email qa-<runId>@example.test, royalty 5, marketing 2, threshold 100000, period "ربع سنوية", notes QA-<runId> notes

## Steps
### TC-01: Create region
1. Navigate to http://localhost:3001/branches and click the tab "المناطق".
2. Assert: the text "الشركة ← المنطقة ← المدينة ← الحي ← الفرع" is visible and the table headers are "الكود", "المنطقة", "المستوى", "تتبع", "الفروع", "الحالة".
3. Click "+ منطقة".
4. Fill "الكود *" with "QA-R-<runId>", "الترتيب" with "5", "الاسم *" with "منطقة QA-<runId>", "بالإنجليزية" with "QA-<runId> Region".
5. Select the level "مدينة" and keep the parent "— منطقة رئيسية —".
6. Click "حفظ".
7. Assert: POST /admin/regions returns 2xx and the modal closes.
8. Assert: a row with code "QA-R-<runId>", name "منطقة QA-<runId>", level "مدينة" and badge "نشطة" is shown with branch count 0.

### TC-02: Create franchisee
1. Click the tab "شركات الامتياز" and click "+ شركة امتياز".
2. Fill "الكود *" with "QA-FR-<runId>".
3. Fill "الاسم القانوني * (كما في السجل)" with "شركة QA-<runId> للامتياز" and "بالإنجليزية" with "QA-<runId> Franchise Co".
4. Fill "الرقم الضريبي (15 رقمًا)" with "300000000000003" and "السجل التجاري" with "1010000000".
5. Fill "المسؤول" with "QA-<runId> Contact", "الجوال" with "0500000000", "البريد الإلكتروني" with "qa-<runId>@example.test".
6. Fill "نسبة على صافي المبيعات (%)" with "5", "نسبة الدعاية والإعلان (%)" with "2", "حد المبيعات للدعاية (ر.س)" with "100000".
7. Select the period "ربع سنوية" and fill "ملاحظات" with "QA-<runId> notes".
8. Click "حفظ".
9. Assert: POST /admin/franchisees returns 2xx and the modal closes.
10. Assert: the row shows code "QA-FR-<runId>", name "شركة QA-<runId> للامتياز", contact line "QA-<runId> Contact · 0500000000", VAT "300000000000003", royalty "5%" and the marketing cell "2% بعد 100,000 ر.س".

### TC-03: Use the franchisee on the branch form (cancel only)
1. Click the tab "الفروع", click "+ فرع جديد" and choose "امتياز تجاري".
2. Assert: the select "شركة الامتياز *" lists "شركة QA-<runId> للامتياز (QA-FR-<runId>)".
3. Click "إلغاء".

## Assertions
- [ ] Region row shows exact level and status
- [ ] Franchisee row shows formatted percentages and threshold
- [ ] Franchisee is selectable in the branch modal
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T11-region-row.png
- T11-franchisee-row.png

## Pass criteria
Both records appear in their tables with the exact data. They are left in place (no delete on this page).
