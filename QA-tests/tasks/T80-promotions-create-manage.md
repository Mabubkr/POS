# T80-promotions-create-manage: Create, filter, toggle, duplicate a promotion and cancel delete

| Field | Value |
|---|---|
| Route | `/promotions` |
| Source | `dashboard/app/promotions/page.tsx` |
| Flow | Create PERCENT promotion via modal, verify card, toggle, duplicate, cancel delete |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 24 |

## Preconditions
- Dev server at http://localhost:3001 and API at http://localhost:3000/api/v1 are running.
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) at http://localhost:3001.
- At least one branch and one menu product exist.

## Test data
- Promo name (AR): `عرض QA-<runId>`
- Promo name (EN): `QA-<runId> Happy`
- Kind: نسبة خصم, percent: `15`
- Duplicate is created by the نسخ button (name is server generated).

## Steps
### TC-01: Page elements and empty/filter bar
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) at http://localhost:3001.
2. Navigate to http://localhost:3001/promotions.
3. Assert: page title "العروض" and button "+ عرض جديد" are visible and enabled after loading ends.
4. Assert: KPI labels "عروض سارية الآن", "مجدولة", "مرات الاستخدام (30 يومًا)", "إجمالي الخصم (30 يومًا)" are visible.
5. Assert: filter buttons "الكل", "ساري", "مجدول", "موقوف", "منتهي" are visible; "الكل" is highlighted.

### TC-02: Create a percent promotion
1. Click "+ عرض جديد".
2. Assert: modal titled "عرض جديد" opens with section "اسم العرض", "نوع العرض", "على ماذا ينطبق؟", "متى وأين؟" and buttons "إلغاء" and "حفظ العرض".
3. Fill "الاسم بالعربية *" with `عرض QA-<runId>`.
4. Fill "الاسم بالإنجليزية (اختياري)" with `QA-<runId> Happy`.
5. Click the kind card "نسبة خصم"; fill "نسبة الخصم (%)" with `15`.
6. Keep "تفعيل العرض عند الحفظ" checked and the hours on "طوال اليوم".
7. Click "حفظ العرض".
8. Assert: modal closes and a card with heading `عرض QA-<runId>` appears in the list.
9. Assert: the card shows badge "ساري الآن" and the switch label "مفعّل".

### TC-03: Filters and toggle
1. Click filter "موقوف". Assert: card `عرض QA-<runId>` is not shown.
2. Click filter "ساري". Assert: card `عرض QA-<runId>` is shown.
3. On the card click the switch "مفعّل".
4. Assert: switch label changes to "موقوف" and badge changes to "موقوف".
5. Click filter "موقوف". Assert: the card is shown.
6. Click the switch again. Assert: label returns to "مفعّل".

### TC-04: Duplicate and cancel delete
1. Click filter "الكل".
2. On the card click "نسخ".
3. Assert: a second card derived from `عرض QA-<runId>` appears (list count increases by 1).
4. On the original card click "حذف".
5. Assert: modal titled "حذف العرض" opens, containing text "لإيقاف مؤقت استخدم مفتاح «موقوف» بدل الحذف." and buttons "إلغاء" and "حذف نهائيًا".
6. Click "إلغاء".
7. Assert: modal closes and both cards still exist.

## Assertions
- [ ] Created card shows the exact Arabic name and badge "ساري الآن"
- [ ] Toggling updates label and badge without page reload
- [ ] Duplicate adds exactly one card
- [ ] Cancel on delete modal keeps all records
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Promotions list on load; filled create modal; created card; delete modal.

## Pass criteria
All assertions in TC-01..TC-04 hold and no record is deleted.
