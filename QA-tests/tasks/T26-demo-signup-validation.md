# T26-demo-signup-validation: Demo form field limits and input filtering

| Field | Value |
|---|---|
| Route | `/demo` |
| Source | `dashboard/app/demo/page.tsx` |
| Flow | HTML5 required/minLength validation, digits-only branches, bad API response |
| Requires auth | no |
| Required role | anonymous |
| Destructive | no |
| Estimated steps | 14 |

## Preconditions
- Browser signed out; /demo loaded.

## Test data
- Short company: `A` (min 2)
- Short name: `QA` (min 3)
- Short password: `abc1234` (7 chars, min 8)
- Branch input: `3ab4`
- Valid email: `qa-<runId>-v@example.test`

## Steps
### TC-01: Required fields block submit
1. Navigate to http://localhost:3001/demo.
2. Check the consent checkbox.
3. Click "ابدأ التجربة الآن" with all fields empty.
4. Assert: browser native validation blocks submission on "اسم المنشأة *"; no POST /public/demo is sent.

### TC-02: Min lengths
1. Type `A` in "اسم المنشأة *", `QA` in "اسمك *", `0500000000` in "الجوال *", the valid email, and `abc1234` in password.
2. Click "ابدأ التجربة الآن".
3. Assert: native validation flags the company name (below 2 chars) and no request is sent.
4. Set company to `QA-<runId> منشأة`; click submit. Assert: validation now flags "اسمك *" (below 3 characters).
5. Set name to `QA-<runId> مستخدم`; click submit. Assert: validation flags the password field (below 8 characters).

### TC-03: Branches digits only
1. Type `3ab4` into "عدد الفروع".
2. Assert: the field value is `34`.

### TC-04: Consent gating
1. Uncheck the consent checkbox.
2. Assert: "ابدأ التجربة الآن" is disabled.

### TC-05: Honeypot hidden
1. Assert: the "الموقع" label/input is not visible to the user (class hp, aria-hidden).

## Assertions
- [ ] No POST sent when native validation fails
- [ ] Branches field strips non-digits
- [ ] Submit disabled without consent
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Native validation bubble for one field

## Pass criteria
All TCs pass.
