# T22-channels-price-matrix-edit: Edit channel price inline in the matrix

| Field | Value |
|---|---|
| Route | `/channels` |
| Source | `dashboard/app/channels/page.tsx` |
| Flow | Create provider, set per-channel price on blur, verify placeholder fallback with markup, clear price |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- An active product exists with base price 28.00 ر.س (use the first product in the table and record its base price B).

## Test data
- Provider: `QA-<runId> جاهز`, markup `20`, commission `10`
- Takeaway price: `30.50`
- Provider price: `35`

## Steps
### TC-01: Setup provider
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/channels and click "+ مزود توصيل".
3. Fill name `QA-<runId> جاهز`, markup `20`, commission `10`; click "حفظ".
4. Assert: new column "QA-<runId> جاهز" with "+20%" appears.

### TC-02: Markup placeholder
1. In the first product row, read the placeholder of the provider column input.
2. Assert: placeholder equals B x 1.20 rounded to 2 decimals (e.g. 33.60 when B is 28.00).
3. Assert: the input is empty (no own price).

### TC-03: Set takeaway price
1. Click the "سفري" input in the first product row, type `30.50`, press Enter.
2. Assert: the PUT /api/v1/admin/channels/prices/<productId> request returns 200.
3. Assert: the input shows "30.5" and has the own-price style.

### TC-04: Set provider price and clear it
1. Type `35` into the provider column input and press Enter.
2. Assert: input value "35".
3. Reload the page.
4. Assert: the values "30.5" and "35" persist in the same cells.
5. Clear the provider input (empty) and press Enter.
6. Assert: input empties and placeholder returns to the markup price from TC-02.

### TC-05: Unchanged value does not save
1. Click the "سفري" input and blur without changing.
2. Assert: no PUT request is sent.

## Assertions
- [ ] Placeholder reflects markup price
- [ ] Price persists after reload
- [ ] Clearing removes the own price
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Matrix with own-price cells
- Matrix after clearing

## Pass criteria
All TCs pass.
