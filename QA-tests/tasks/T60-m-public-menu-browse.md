# T60-m-public-menu-browse: Public QR menu browse, search, filter and item sheet

| Field | Value |
|---|---|
| Route | `/m` |
| Source | `dashboard/app/m/page.tsx` |
| Flow | Open public menu by branch code, search, sort, open item sheet, close |
| Requires auth | no |
| Required role | anonymous for public pages |
| Destructive | no |
| Estimated steps | 20 |

## Preconditions
- Dashboard at http://localhost:3001, API at http://localhost:3000/api/v1.
- At least one branch has the electronic menu enabled and a `menuCode` (see T62). Read the code from the branch link shown on `/menu-qr` tab `الفروع ورموز QR` (link format `/m?b=<code>`).
- The menu has at least 2 products in at least one category.
- Run in a fresh browser context with no stored login (public page).

## Test data
- Branch code: `<menuCode>` from `/menu-qr` (variable BRANCH_CODE).
- Search term with no match: `QA-<runId>-nomatch`.
- Search term that matches: the first word of any visible product name (variable WORD).

## Steps
### TC-01: Menu loads for a valid branch code
1. Navigate to `http://localhost:3001/m?b=<BRANCH_CODE>`.
2. Assert: a request `GET http://localhost:3000/api/v1/public/menu/<BRANCH_CODE>` returns 200.
3. Assert: the skeleton (element with `aria-busy="true"`) disappears and the header `h1` shows the company name.
4. Assert: the search input with placeholder `ابحث عن صنف…` is visible.
5. Assert: a nav with `aria-label="الأقسام"` shows one tab button per category.
6. Assert: each product card shows the price followed by `ر.س`.
7. Assert: the footer shows the text `منيو إلكتروني بواسطة زمام`.

### TC-02: Search filters items and shows the count
1. Type WORD into the search input `ابحث عن صنف…`.
2. Assert: the line with the item count appears (format `N صنف` / `N أصناف`) and every visible card contains WORD in its name, description or category name.
3. Clear the search input and type `QA-<runId>-nomatch`.
4. Assert: the text `لا توجد أصناف مطابقة` is visible and no product cards are shown.
5. Clear the search input.
6. Assert: all categories and cards are shown again and the count line is gone.

### TC-03: Sort sheet
1. Click the button with aria-label `تصفية`.
2. Assert: a dialog with aria-label `تصفية` is visible with headings `الترتيب` and `إخفاء الأصناف التي تحتوي على`, and the note `المعلومات استرشادية؛ إن كانت لديك حساسية شديدة فاسأل الموظف قبل الطلب.`.
3. Click the chip `الأقل سعرًا`.
4. Assert: the chip `الأقل سعرًا` has class `on`.
5. Click the button starting with `عرض النتائج`.
6. Assert: the dialog closes and within each category the prices ascend from first to last card.
7. Reopen `تصفية`, click `الأعلى سعرًا`, close with `عرض النتائج`.
8. Assert: within each category the prices descend.
9. Reopen `تصفية`, click `مسح`, close with `عرض النتائج`.
10. Assert: the original menu order is restored.

### TC-04: Item details sheet
1. Click the first product card.
2. Assert: a dialog whose aria-label equals the product name is visible with an `h3` equal to the product name.
3. Assert: the price in `ر.س` matches the card price.
4. Click the button with aria-label `إغلاق`.
5. Assert: the dialog is closed after the closing animation and the page is still on `/m?b=<BRANCH_CODE>`.
6. Click the first product card again and click outside the sheet on the dim backdrop.
7. Assert: the dialog closes.

### TC-05: Category tab navigation
1. Click the second category tab (skip if only one category).
2. Assert: that tab has class `on` and the page scrolls so the matching section `#c-<id>` is near the top.

## Assertions
- [ ] Menu loads with company name, categories, prices in `ر.س`
- [ ] Search narrows results and the empty text `لا توجد أصناف مطابقة` appears for no match
- [ ] Sort chips reorder prices ascending and descending
- [ ] Item sheet opens and closes
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- `T60-01-menu-loaded.png` after TC-01
- `T60-02-no-match.png` after TC-02 step 4
- `T60-03-filter-sheet.png` after TC-03 step 2
- `T60-04-item-sheet.png` after TC-04 step 2

## Pass criteria
All assertions in TC-01 to TC-05 hold with no console errors and no unexpected failed requests.
