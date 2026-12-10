import { expect, test, Page } from '@playwright/test';
import { randomUUID } from 'crypto';
import { account, db, login } from './helpers';

/**
 * «سجل التدقيق»: الصفوف المزروعة مباشرة (السجل للقراءة فقط من الواجهة): عرض الفروق (قبل ← بعد، المضاف والمحذوف،
 * الأسرار بلا قيم)، البحث بنص فيه % حرفيًا، فلتر النوع والمستخدم، سجل عنصر واحد، وتاريخ بلا نتائج.
 */
test.describe.configure({ mode: 'serial' });

test.describe('سجل التدقيق', () => {
  const P1 = 'منتج E2E تدقيق أ', P2 = 'خصم E2E 50%', P3 = 'خصم E2E 500', ROLE = 'دور E2E تدقيق';
  const entityA = randomUUID();
  let userName = '';
  const rowOf = (page: Page, text: string) => page.locator('table.audit tbody tr', { hasText: text });

  test.beforeAll(async () => {
    const prisma = db() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      const company = await prisma.company.findFirstOrThrow({ where: { name: account().company } });
      const user = await prisma.user.findFirstOrThrow({ where: { companyId: company.id }, orderBy: { createdAt: 'asc' } });
      userName = user.name;
      const base = { companyId: company.id, userId: user.id, userName: user.name, entity: 'product' };
      const now = Date.now();
      await prisma.auditLog.createMany({
        data: [
          { ...base, action: 'product.update', label: 'تعديل منتج', entityId: entityA, entityName: P1, createdAt: new Date(now - 3000),
            changes: [{ f: 'price', from: 1000, to: 1250 }, { f: 'isAvailable', from: true, to: false }] },
          { ...base, action: 'product.create', label: 'إضافة منتج', entityId: entityA, entityName: P1, createdAt: new Date(now - 4000),
            changes: [{ f: 'name', from: null, to: P1 }] },
          { ...base, action: 'product.update', label: 'تعديل منتج', entityId: randomUUID(), entityName: P2, createdAt: new Date(now - 5000), changes: [{ f: 'name', from: 'ق', to: P2 }] },
          { ...base, action: 'product.update', label: 'تعديل منتج', entityId: randomUUID(), entityName: P3, createdAt: new Date(now - 6000), changes: [{ f: 'name', from: 'ق', to: P3 }] },
          { ...base, entity: 'role', action: 'role.update', label: 'تعديل دور', entityId: randomUUID(), entityName: ROLE, createdAt: new Date(now - 7000),
            changes: [{ f: 'permissions', from: ['reports.view'], to: ['menu.edit'] }, { f: 'passwordHash', from: '•••', to: '•••' }] },
        ],
      });
    } finally {
      await prisma.$disconnect();
    }
  });

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/audit');
    await expect(rowOf(page, P1).first()).toBeVisible();
  });

  test('عرض الفروق: قبل ← بعد، قائمة بمضاف ومحذوف، والسر بلا قيم', async ({ page }) => {
    const upd = rowOf(page, 'تعديل منتج').filter({ hasText: P1 });
    await expect(upd).toContainText(userName);
    await expect(upd).toContainText('السعر');
    await expect(upd.locator('.strike').first()).toContainText('10');
    await expect(upd.locator('.pos').first()).toContainText('12.5');
    await expect(upd).toContainText('متاح في الفرع');
    const role = rowOf(page, ROLE);
    await expect(role.locator('.pos')).toContainText('menu.edit');
    await expect(role.locator('.neg')).toContainText('reports.view');
    await expect(role).toContainText('كلمة المرور');
    await expect(role).toContainText('تغيّر');
    await expect(role).not.toContainText('•••');
  });

  test('البحث بنص فيه % يطابق حرفيًا ولا يعتبره رمزًا', async ({ page }) => {
    const search = page.getByPlaceholder('بحث باسم المنتج أو المستخدم');
    await search.fill('E2E 50%');
    await expect(rowOf(page, P2)).toBeVisible();
    await expect(rowOf(page, P3)).toHaveCount(0);
    await search.fill('%');
    await expect(rowOf(page, P2)).toBeVisible();
    await expect(rowOf(page, P1)).toHaveCount(0);
    await search.fill('لا-يوجد-اسم-كهذا');
    await expect(page.getByText('لا توجد أحداث بهذه الفلاتر')).toBeVisible();
  });

  test('فلتر نوع الحدث والمستخدم', async ({ page }) => {
    await page.getByLabel('نوع الحدث').selectOption({ label: 'الأدوار والصلاحيات' });
    await expect(rowOf(page, ROLE)).toBeVisible();
    await expect(rowOf(page, P1)).toHaveCount(0);
    await page.getByLabel('نوع الحدث').selectOption({ label: 'كل الأحداث' });
    await page.getByLabel('المستخدم').selectOption({ label: userName });
    await expect(rowOf(page, P1).first()).toBeVisible();
    await expect(page.locator('.error-box')).toHaveCount(0);
  });

  test('«السجل» يعرض تغييرات عنصر واحد، والإلغاء يعيد الكل', async ({ page }) => {
    await rowOf(page, 'إضافة منتج').filter({ hasText: P1 }).getByRole('button', { name: 'السجل' }).click();
    await expect(page.getByRole('button', { name: /سجل عنصر واحد/ })).toBeVisible();
    await expect(rowOf(page, P1)).toHaveCount(2);
    await expect(rowOf(page, ROLE)).toHaveCount(0);
    await page.getByRole('button', { name: /سجل عنصر واحد/ }).click();
    await expect(rowOf(page, ROLE)).toBeVisible();
  });

  test('فترة مستقبلية بلا أحداث', async ({ page }) => {
    await page.getByLabel('من').fill('2099-01-01');
    await expect(page.getByText('لا توجد أحداث بهذه الفلاتر')).toBeVisible();
  });
});
