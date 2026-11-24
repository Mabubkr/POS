# T31-guide-search-toc: User guide table of contents and search

| Field | Value |
|---|---|
| Route | `/guide` |
| Source | `dashboard/app/guide/page.tsx` |
| Flow | Read-only: verify TOC, sections, search filter, no-results state, deep link |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 14 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Search term with results: `البدء`
- Search term without results: `QA-<runId>-zzzz`

## Steps
### TC-01: Page elements
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/guide.
3. Assert: title "دليل الاستخدام"; search input placeholder "ابحث في الدليل…" is visible.
4. Assert: the TOC sidebar lists at least one group heading and links; section "البدء السريع: تجهيز المنشأة" is present with group "البداية".
5. Assert: each section card shows its title, intro, and (when present) an ordered steps list.
6. Assert: footer text "لم تجد ما تبحث عنه؟" with link "افتح تذكرة دعم" (-> /support).
7. Assert: a section with a screen path shows button "فتح الشاشة".

### TC-02: Search filter
1. Type `البدء` into the search input.
2. Assert: "البدء السريع: تجهيز المنشأة" remains and the number of sections is less than the initial count.
3. Type `QA-<runId>-zzzz`.
4. Assert: the card shows "لا توجد نتائج لـ «QA-<runId>-zzzz». جرّب كلمة أخرى، أو اسألنا من" with a link "الدعم الفني".
5. Clear the input. Assert: all sections return.

### TC-03: TOC click and deep link
1. Click the TOC link "البدء السريع: تجهيز المنشأة".
2. Assert: URL hash becomes #start and the link has the active (on) style and the section card has the flash style.
3. Navigate to http://localhost:3001/guide#dashboard.
4. Assert: the section "لوحة القيادة" is flashed/active and scrolled into view.

## Assertions
- [ ] TOC, search, no-results state correct
- [ ] Hash deep link activates section
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Default page
- No-results state

## Pass criteria
All TCs pass.
