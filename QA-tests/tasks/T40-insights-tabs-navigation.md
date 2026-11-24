# T40-insights-tabs-navigation: Insights tabs, deep link and daily digest note

| Field | Value |
|---|---|
| Route | `/insights` |
| Source | `dashboard/app/insights/page.tsx` |
| Flow | Read-only: tab switching, `?tab=` deep link, static explanatory text |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 20 |

## Preconditions
- Dev server at http://localhost:3001 and API at http://localhost:3000/api/v1 are running.
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Run marker: QA-<runId> (no data is created by this task).
- Tab labels in order: الملخص اليومي, إنذار المزامنة, الحالات غير المعتادة, فروع الامتياز, تآكل الهامش, هندسة المنيو, مقارنة الفروع, ربحية القنوات.

## Steps
### TC-01: Default tab and tab bar
1. Navigate to http://localhost:3001/insights.
2. Assert: page title in the shell is "التحليلات الذكية".
3. Assert: a tablist contains exactly 8 tabs with the labels listed in Test data, in that order.
4. Assert: tab "الملخص اليومي" has aria-selected="true" and all other tabs have aria-selected="false".
5. Assert: the heading "الملخص الذكي" is visible.
6. Assert: the paragraph starting "التحليلات تُحسب داخل النظام من بيانات منشأتك فقط" is visible.

### TC-02: Tab switching updates the URL
1. Click tab "الحالات غير المعتادة".
2. Assert: the browser URL is http://localhost:3001/insights?tab=anomalies and the tab has aria-selected="true".
3. Assert: the heading "أنماط غير معتادة لدى الكاشير والفروع" is visible.
4. Click tab "هندسة المنيو".
5. Assert: the URL ends with `?tab=menu` and the "كيف يُصنَّف الصنف؟" summary is visible after loading.
6. Click tab "إنذار المزامنة", then "فروع الامتياز", then "تآكل الهامش", then "مقارنة الفروع", then "ربحية القنوات".
7. Assert: after each click the clicked tab has aria-selected="true", the URL ends with `?tab=sync`, `?tab=franchise`, `?tab=margin`, `?tab=benchmark`, `?tab=channels` respectively, and exactly one of: a loading text "جارٍ التحليل…" or an empty-state/table is shown (no blank panel).
8. Click tab "الملخص اليومي".
9. Assert: the URL is exactly http://localhost:3001/insights (no query string).

### TC-03: Deep link selects the tab
1. Navigate to http://localhost:3001/insights?tab=menu.
2. Assert: tab "هندسة المنيو" has aria-selected="true" and the select with aria-label "الفئة" is visible.
3. Navigate to http://localhost:3001/insights?tab=unknown_tab.
4. Assert: tab "الملخص اليومي" has aria-selected="true" (invalid value is ignored).

## Assertions
- [ ] All 8 tabs rendered with exact Arabic labels
- [ ] URL query reflects the selected tab and the digest tab clears it
- [ ] Deep link `?tab=menu` selects the menu tab; unknown value falls back to digest
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T40-01-default-digest.png
- T40-02-menu-tab-deeplink.png

## Pass criteria
Every Assert line holds; no uncaught console errors; no 4xx/5xx responses except an explicitly expected one.
