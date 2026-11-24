# T27-driver-trip-deliver: Driver confirms a delivery and records a failed stop

| Field | Value |
|---|---|
| Route | `/driver` |
| Source | `dashboard/app/driver/page.tsx` |
| Flow | Open trip link, show load list, deliver one stop, fail another |
| Requires auth | no |
| Required role | anonymous |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- A supply trip in status DEPARTED with at least 2 PENDING stops exists; its public driver link token is resolved as <TRIP_TOKEN> (from the supply/trips share link created by the environment). Browser signed out.
- If no such trip is available, record as blocked.

## Test data
- Receiver: `QA-<runId> مستلم`
- Fail reason: `QA-<runId> الفرع مغلق`

## Steps
### TC-01: Load trip
1. Navigate to http://localhost:3001/driver?t=<TRIP_TOKEN>.
2. Assert: header shows "رحلة " followed by the trip number and the text "من " + source name.
3. Assert: progress text "باقي N من M" is visible with N equal to the number of pending stops.
4. Assert: the first pending stop is highlighted as next, with buttons "تعذّر" and "تم التسليم".

### TC-02: Load list
1. Click "عرض قائمة التحميل كاملة".
2. Assert: the load list appears and the button text becomes "إخفاء قائمة التحميل كاملة".
3. Click it again. Assert: list hidden.

### TC-03: Deliver
1. On the first pending stop click "تم التسليم".
2. Assert: label "اسم من استلم في الفرع" shown; "تأكيد التسليم" is disabled while the input is empty.
3. Type `QA-<runId> مستلم`. Assert: "تأكيد التسليم" enabled.
4. Click "تأكيد التسليم" (deny or allow geolocation).
5. Assert: POST /api/v1/public/trips/<token>/stops/<stopId>/deliver returns 2xx.
6. Assert: the stop shows "✓ سُلّمت لـ QA-<runId> مستلم" and progress count N decreases by 1.

### TC-04: Fail a stop
1. On the next pending stop click "تعذّر".
2. Assert: label "سبب تعذّر التسليم" shown and "تسجيل التعذّر" disabled.
3. Type `QA-<runId> الفرع مغلق` and click "تسجيل التعذّر".
4. Assert: the stop shows "تعذّر التسليم: QA-<runId> الفرع مغلق".

### TC-05: Back button
1. If a pending stop remains, click "تعذّر", type "x", click "رجوع".
2. Assert: the form closes, buttons "تعذّر" and "تم التسليم" return, no request sent.

## Assertions
- [ ] Delivered and failed stops render with exact texts
- [ ] Progress counter updates
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Trip header and stops
- After delivery

## Pass criteria
All TCs pass.
