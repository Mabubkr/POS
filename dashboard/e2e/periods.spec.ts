import { expect, test, Page } from '@playwright/test';
import { account, db, login } from './helpers';

/**
 * «إقفال الأشهر ومزامنة الفروع»: حالة مزامنة الأجهزة، فحص كل الفروع لشهر مضى (2020-03 بأجهزة مزروعة:
 * فرع جاهز وفرع عليه طلبات معلّقة)، الإقفال الجماعي، الإقفال الإجباري، إعادة الفتح، شهر لم ينتهِ،
 * وطلب «التحقق من وصول المبيعات» وإنهاؤه بسبب.
 */
test.describe.configure({ mode: 'serial' });

const MONTH = '2020-03';

test.describe('إقفال الأشهر', () => {
  let ready = { branch: '', device: '' };
  let blocked = { branch: '', device: '' };
  const note = `فحص E2E ${Date.now().toString(36)}`;

  const monthCard = (page: Page) => page.locator('.card').filter({ has: page.getByRole('heading', { name: 'إقفال شهر', exact: true }) });
  const closedCard = (page: Page) => page.locator('.card').filter({ has: page.getByRole('heading', { name: 'الأشهر المقفلة' }) });
  const syncCard = (page: Page) => page.locator('.card').filter({ has: page.getByRole('heading', { name: 'حالة مزامنة أجهزة الكاشير' }) });
  const checksCard = (page: Page) => page.locator('.card').filter({ has: page.getByRole('heading', { name: 'التحقق من وصول المبيعات حتى تاريخ' }) });
  const rowIn = (card: ReturnType<typeof monthCard>, name: string) => card.getByRole('row').filter({ hasText: name });

  async function checkAll(page: Page, month = MONTH) {
    const card = monthCard(page);
    await card.getByLabel('الشهر').fill(month);
    await card.getByRole('button', { name: 'فحص كل الفروع' }).click();
    await expect(card.locator('.ftiles')).toBeVisible();
  }

  test.beforeAll(async () => {
    const prisma = db() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      const company = await prisma.company.findFirstOrThrow({ where: { name: account().company } });
      const devices = await prisma.device.findMany({
        where: { type: 'CASHIER', branch: { companyId: company.id, locationType: 'STORE' } },
        include: { branch: { select: { id: true, name: true } } },
        orderBy: [{ name: 'asc' }],
      });
      const byBranch = new Map<string, typeof devices>();
      for (const d of devices) byBranch.set(d.branchId, [...(byBranch.get(d.branchId) ?? []), d]);
      const branches = [...byBranch.values()].filter((ds) => ds.length > 0);
      expect(branches.length, 'يلزم فرعان لهما أجهزة كاشير').toBeGreaterThanOrEqual(2);
      const [okB, badB] = [branches[0], branches[1]];
      const tag = account().tag;
      for (const [list, pending] of [[okB, 0], [badB, 3]] as const) {
        for (const d of list) {
          await prisma.device.update({
            where: { id: d.id },
            data: {
              createdAt: new Date('2020-01-01T00:00:00Z'), lastSyncAt: new Date('2020-04-05T10:00:00Z'),
              pendingCount: pending, oldestPendingAt: pending ? new Date('2020-03-10T10:00:00Z') : null,
              apiTokenHash: `e2e-per-${tag}-${d.id}`,
            },
          });
        }
      }
      ready = { branch: okB[0].branch.name, device: okB[0].name };
      blocked = { branch: badB[0].branch.name, device: badB[0].name };
    } finally {
      await prisma.$disconnect();
    }
  });

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/periods');
    await expect(page.getByRole('heading', { name: 'حالة مزامنة أجهزة الكاشير' })).toBeVisible();
  });

  test('حالة المزامنة: جهاز عليه طلبات معلّقة ظاهر، والفلتر يخفي غيره', async ({ page }) => {
    const card = syncCard(page);
    const badRow = card.getByRole('row').filter({ hasText: blocked.branch }).first();
    await expect(badRow).toContainText('لديه مبيعات لم تُرسل');
    await expect(badRow).toContainText('3');
    const okRow = card.getByRole('row').filter({ hasText: ready.branch }).first();
    await expect(okRow).toContainText('غير متصل منذ مدة');
    // مربع «عليه مبيعات لم تُرسل» يفلتر
    await card.getByRole('button', { name: /عليه مبيعات لم تُرسل/ }).click();
    await expect(card.getByRole('row').filter({ hasText: blocked.branch }).first()).toBeVisible();
    await expect(card.getByRole('row').filter({ hasText: ready.branch })).toHaveCount(0);
    // البحث بنص لا يطابق شيئًا
    await card.getByRole('button', { name: /كل الأجهزة/ }).click();
    await card.getByLabel('بحث').fill('لا-يوجد-جهاز-بهذا-الاسم');
    await expect(card.getByText('لا نتائج')).toBeVisible();
  });

  test('فحص كل الفروع لشهر مضى: جاهز ومحجوب وغير مؤكد', async ({ page }) => {
    await checkAll(page);
    const card = monthCard(page);
    await expect(rowIn(card, ready.branch).first()).toContainText('جاهز للإقفال');
    await expect(rowIn(card, blocked.branch).first()).toContainText('مبيعات لم تُرسل');
    await expect(rowIn(card, blocked.branch).first()).toContainText('لم يُرسل');
    // فروع بلا أجهزة خلال الشهر: «لا يمكن التأكيد»
    await expect(card.getByRole('button', { name: /لا يمكن تأكيد الاكتمال/ })).toBeVisible();
    // مربع التصفية
    await card.getByRole('button', { name: /جاهز للإقفال/ }).first().click();
    await expect(rowIn(card, ready.branch).first()).toBeVisible();
    await expect(rowIn(card, blocked.branch)).toHaveCount(0);
  });

  test('الإقفال الجماعي للجاهز فقط، ثم الإقفال الإجباري للمحجوب، ثم إعادة الفتح', async ({ page }) => {
    await checkAll(page);
    const card = monthCard(page);
    // المحجوب بلا خانة تحديد (الجاهز وحده يُحدَّد)
    await expect(card.getByLabel(`تحديد ${blocked.branch}`)).toHaveCount(0);
    await card.getByLabel(`تحديد ${ready.branch}`).check();
    page.once('dialog', (d) => d.accept());
    await card.getByRole('button', { name: /إقفال المحدد \(1\)/ }).click();
    await expect(card.getByText('أُقفل 1 فرع')).toBeVisible();
    await expect(rowIn(card, ready.branch).first()).toContainText('مقفل');

    // الأشهر المقفلة تعرضه لهذا الشهر
    const closed = closedCard(page);
    await closed.getByLabel('الشهر').fill(MONTH);
    await expect(rowIn(closed, ready.branch).first()).toContainText(MONTH);

    // المحجوب: نافذة الأدلة بلا زر إقفال عادي، وفيها «إقفال رغم التحذيرات»
    await rowIn(card, blocked.branch).first().getByRole('button', { name: 'التفاصيل' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('أجهزة لديها مبيعات من هذا الشهر لم تُرسل');
    await expect(dlg).toContainText(blocked.device);
    await expect(dlg.getByRole('button', { name: 'إقفال الشهر', exact: true })).toHaveCount(0);
    page.once('dialog', (d) => d.accept());
    await dlg.getByRole('button', { name: 'إقفال رغم التحذيرات' }).click();
    await expect(dlg).toHaveCount(0);
    await expect(rowIn(card, blocked.branch).first()).toContainText('إجباري');
    await expect(rowIn(closed, blocked.branch).first()).toContainText('إقفال إجباري');

    // إعادة فتح الجاهز: يختفي من المقفلة ويعود «جاهز للإقفال»
    page.once('dialog', (d) => d.accept());
    await rowIn(closed, ready.branch).first().getByRole('button', { name: 'إعادة فتح' }).click();
    await expect(rowIn(closed, ready.branch)).toHaveCount(0);
    await expect(rowIn(card, ready.branch).first()).toContainText('جاهز للإقفال');
  });

  test('فرع مقفل مسبقًا يُبلّغ بذلك، وشهر لم ينتهِ لا يُقفل', async ({ page }) => {
    await checkAll(page);
    const card = monthCard(page);
    await rowIn(card, blocked.branch).first().getByRole('button', { name: 'التفاصيل' }).click();
    await expect(page.getByRole('dialog')).toContainText('هذا الشهر مقفل مسبقًا لهذا الفرع');
    await expect(page.getByRole('dialog').getByRole('button', { name: /إقفال/ })).toHaveCount(0);
    await page.getByRole('dialog').getByRole('button', { name: 'إلغاء' }).click();

    await checkAll(page, '2099-01');
    await expect(card.getByText('لا نتائج')).toHaveCount(0);
    await expect(card.getByRole('button', { name: /الشهر لم ينتهِ/ })).toBeVisible();
    await rowIn(card, ready.branch).first().getByRole('button', { name: 'التفاصيل' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('الشهر لم ينتهِ بعد');
    await expect(dlg.getByRole('button', { name: /إقفال/ })).toHaveCount(0);
  });

  test('طلب التحقق من وصول المبيعات: يُنشأ ويُنهى بسبب لا يقل عن 3 أحرف', async ({ page }) => {
    const card = checksCard(page);
    await card.getByPlaceholder(/ملاحظة/).fill(note);
    await card.getByRole('button', { name: 'طلب جديد' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('وصول المبيعات حتى');
    await expect(dlg).toContainText(note);
    await dlg.getByRole('button', { name: 'إعادة فحص غير المكتمل' }).click();
    await expect(dlg.getByText(/لم يكتمل فرع جديد منذ آخر فحص|اكتمل الآن/)).toBeVisible();

    // إنهاء الطلب: سبب قصير يُعطّل التأكيد
    await dlg.getByRole('button', { name: 'إنهاء الطلب' }).click();
    const reason = dlg.getByLabel('سبب إنهاء الطلب');
    await reason.fill('  x ');
    await expect(dlg.getByRole('button', { name: 'تأكيد الإنهاء' })).toBeDisabled();
    await dlg.getByRole('button', { name: 'تراجع' }).click();
    await expect(dlg.getByRole('button', { name: 'إنهاء الطلب' })).toBeVisible();
    await dlg.getByRole('button', { name: 'إنهاء الطلب' }).click();
    await dlg.getByLabel('سبب إنهاء الطلب').fill('فرع مغلق');
    await dlg.getByRole('button', { name: 'تأكيد الإنهاء' }).click();
    await expect(dlg.getByRole('button', { name: 'إنهاء الطلب' })).toHaveCount(0);
    await dlg.getByRole('button', { name: 'إغلاق', exact: true }).first().click();
    await expect(card.getByRole('row').filter({ hasText: note })).toContainText('مُنهى');
  });
});
