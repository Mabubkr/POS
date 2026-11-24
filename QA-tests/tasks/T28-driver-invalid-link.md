# T28-driver-invalid-link: Driver page with missing or invalid token

| Field | Value |
|---|---|
| Route | `/driver` |
| Source | `dashboard/app/driver/page.tsx` |
| Flow | Open without token and with a bad token |
| Requires auth | no |
| Required role | anonymous |
| Destructive | no |
| Estimated steps | 6 |

## Preconditions
- Browser signed out.

## Test data
- Bad token: `QA-<runId>-invalid`

## Steps
### TC-01: Missing token
1. Navigate to http://localhost:3001/driver.
2. Assert: the text "الرابط ناقص" is displayed.
3. Assert: no request to /public/trips is sent.

### TC-02: Invalid token
1. Navigate to http://localhost:3001/driver?t=QA-<runId>-invalid.
2. Assert: GET /api/v1/public/trips/QA-<runId>-invalid returns a 4xx status (expected failure).
3. Assert: the page shows an error message in place of the trip (server message, or "تعذّر الاتصال" when no message is returned); no stop sections render.

## Assertions
- [ ] "الرابط ناقص" shown for missing token
- [ ] Error text shown for bad token
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Both error states

## Pass criteria
Both TCs pass; the only failed request is the expected 4xx in TC-02.
