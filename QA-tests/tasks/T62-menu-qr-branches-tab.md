# T62-menu-qr-branches-tab: Branch QR codes tab, links and toggle

| Field | Value |
|---|---|
| Route | `/menu-qr` |
| Source | `dashboard/app/menu-qr/page.tsx` |
| Flow | Open tab, verify branch cards, copy link, toggle menu off and on |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- At least one branch exists. Note: toggling off then on restores the original state; the branch used must start as `مفعّل`.

## Test data
- Branch under test: first branch card whose switch label is `مفعّل` (variable BRANCH).

## Steps
### TC-01: Page and tabs
1. Navigate to `http://localhost:3001/menu-qr`.
2. Assert: page title `المنيو الإلكتروني (QR)` is visible.
3. Assert: tabs exist with texts `الهوية`, `البانرات`, `الأقسام`, `الأصناف والحساسية`, `الفروع ورموز QR`, and `الهوية` is selected (aria-selected true).
4. Assert: a phone preview aside is visible.
5. Click tab `الفروع ورموز QR`.
6. Assert: the intro text starting `لكل فرع رابط ثابت ورمز QR` is visible.
7. Assert: every branch has a card with the branch name `h2` and a switch showing `مفعّل` or `متوقف`.

### TC-02: Link, copy and preview for an enabled branch
1. In BRANCH card, assert the read-only input (dir ltr) value matches `http://localhost:3001/m?b=<code>`.
2. Assert: an element with aria-label `رمز QR لمنيو <BRANCH name>` contains an `svg`.
3. Assert: buttons `نسخ الرابط`, `معاينة`, `صورة QR`, `طباعة بطاقة الطاولة` are visible.
4. Click `نسخ الرابط`.
5. Assert: the button text becomes `تم النسخ` (reverts to `نسخ الرابط` after about 2 seconds) when clipboard permission is granted.
6. Assert: the link `معاينة` has `href` equal to the input value and `target="_blank"`.

### TC-03: Disable and re-enable the menu
1. Click the switch of BRANCH.
2. Assert: a request `PUT /api/v1/admin/menu-qr/branches/<id>` with body `{"enabled":false}` returns 2xx.
3. Assert: the switch label becomes `متوقف` and the card shows `المنيو متوقف: من يمسح الرمز يرى «المنيو غير متاح». الرمز المطبوع يبقى صالحًا عند إعادة التفعيل.`.
4. Click the switch again.
5. Assert: a request `PUT` with body `{"enabled":true}` returns 2xx and the label returns to `مفعّل` with the same link as in TC-02.

## Assertions
- [ ] Five tabs with exact Arabic labels
- [ ] Branch card shows name, switch, QR svg, link and four action buttons
- [ ] Toggle sends `enabled` false then true and the original state is restored
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- `T62-01-branches-tab.png` after TC-01
- `T62-02-disabled-branch.png` after TC-03 step 3

## Pass criteria
Branch state is identical to the start after TC-03 and all assertions hold.
