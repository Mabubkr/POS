# ميزان المراجعة — خطة الاختبار
Source: SCRUM-6 (Done; fix 1a865c6 was dashboard-only) + `StockService.trialBalance`, `GET /admin/inventory/reports/trial-balance`
Already covered: none in `backend/test` or `dashboard/e2e`. Manual QA task `QA-tests/tasks/T50-inventory-reports-tabs-filters.md` covers the page.

## Backend
| ID | الحالة | المدخلات | النتيجة المتوقعة | Priority |
|---|---|---|---|---|
| B1 | كل الفروع متوازن رغم تحويل بين فرعين وسداد مورد بلا فرع | قيد تحويل (مدين فرع 1 / دائن فرع 2) + قيد سداد بلا فرع | `totalDebit == totalCredit` | P0 |
| B2 | تصفية فرع: الفرق يساوي مبلغ التحويل ومعكوس بين الفرعين | نفس القيود، `branchId` لكل فرع | فرع 1 مدين أكثر بمبلغ التحويل، فرع 2 دائن أكثر بنفس المبلغ | P1 |
| B3 | قيد متوازن بكسور الهللة لا يظهر غير متوازن | قيد واحد: 1100 مدين 100.40، 5100 مدين 100.40، 2100 دائن 200.80 | `totalDebit == totalCredit` | P0 |
| B4 | عزل المنشآت: قيود منشأة أخرى لا تظهر | منشأة ثانية بقيود في نفس الفترة | الأرقام لا تتغير | P0 |
| B5 | مستخدم محصور في فرع 1 لا يرى فرع 2 | `branchId=فرع 2` بمستخدم BRANCHES | 403؛ وفرعه 200 | P0 |
| B6 | مستخدم بلا صلاحية `inventory.reports` | — | 403 | P1 |
| B7 | الفترة: `to` شامل لليوم، وما قبل `from` مستبعد | قيود في 3 أيام | يشمل اليومين المطلوبين فقط | P1 |
| B8 | تكلفة طلب بعد منتصف الليل تتبع يوم عمله (بداية اليوم من الإعدادات، 4:00 ص افتراضيًا) | طلب حقيقي 3:30 ص بوصفة | تكلفة المبيعات في يوم عمل الطلب، لا في اليوم التقويمي | P0 |

## E2E
| ID | السيناريو | الخطوات | النتيجة المتوقعة | Priority |
|---|---|---|---|---|
| E1 | شارة «فرق تحويلات بين الفروع» عند تصفية فرع | `/inventory/reports` ← ميزان المراجعة ← فرع واحد | شارة تحذير بالمبلغ + الشرح، لا «غير متوازن» | P1 |
| E2 | «كل الفروع» متوازن | نفس الصفحة بكل الفروع | «متوازن» | P1 |

## Out of scope / open questions
- Decided: accounting reports follow the business day start from Settings (company, with per-branch override), like sales reports and day close. Covered by B8.
