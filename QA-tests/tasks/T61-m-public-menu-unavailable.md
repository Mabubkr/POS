# T61-m-public-menu-unavailable: Public menu error state for missing or invalid code

| Field | Value |
|---|---|
| Route | `/m` |
| Source | `dashboard/app/m/page.tsx` |
| Flow | Open the menu without a code and with an unknown code and verify the unavailable screen |
| Requires auth | no |
| Required role | anonymous for public pages |
| Destructive | no |
| Estimated steps | 8 |

## Preconditions
- Dashboard at http://localhost:3001, API at http://localhost:3000/api/v1.
- Fresh browser context, not signed in.

## Test data
- Unknown code: `QA-<runId>-nocode`.

## Steps
### TC-01: No branch code
1. Navigate to `http://localhost:3001/m`.
2. Assert: the heading `h1` reads `المنيو غير متاح حاليًا`.
3. Assert: the paragraph reads `اطلب المنيو من الموظف، أو حاول بعد قليل.`.
4. Assert: no request to `/public/menu/` is sent.
5. Assert: no search input and no category tabs are rendered.

### TC-02: Unknown branch code
1. Navigate to `http://localhost:3001/m?b=QA-<runId>-nocode`.
2. Assert: a request `GET /api/v1/public/menu/QA-<runId>-nocode` returns a non-2xx status (expected failure).
3. Assert: the heading `h1` reads `المنيو غير متاح حاليًا` and the hint `اطلب المنيو من الموظف، أو حاول بعد قليل.` is visible.

## Assertions
- [ ] Both error states show `المنيو غير متاح حاليًا`
- [ ] The unknown-code request is the only failed request and is expected
- [ ] No console errors other than the expected failed fetch
- [ ] No failed network requests except expected

## Screenshots required
- `T61-01-no-code.png` after TC-01
- `T61-02-unknown-code.png` after TC-02

## Pass criteria
Both URLs render the unavailable screen with exact texts and no crash.
