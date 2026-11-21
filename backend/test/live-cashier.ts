/**
 * الكاشير مع الخادم الحقيقي: يشغّل الخادم على منفذ محلي، ويُنشئ منشأة اختبار بجهاز كاشير ومنيو
 * (أحجام، إضافات، عرض)، ثم يشغّل اختبار الكاشير test/live/live_sync_test.dart بمكوّنات التطبيق
 * الفعلية (قاعدة الجهاز، المزامنة، الاتصال، السلة) ضد هذا الخادم، ويحذف المنشأة بعده.
 *
 *   npm run test:live            (يحتاج flutter في PATH وقاعدة الاختبار مثل بقية الاختبارات)
 */
import { spawn } from 'child_process';
import { join } from 'path';
import { cleanup, seed, startApp } from './helpers';

async function main() {
  process.env.NODE_ENV = 'test';
  const c = await startApp();
  const f = await seed(c.prisma);
  let code = 1;
  try {
    // المنيو: إضافات على الصنف، وعرض نسبة على الفئة (يُطبَّق في الكاشير من بيانات الخادم)
    const group = await c.prisma.modifierGroup.create({
      data: {
        companyId: f.companyId, name: 'إضافات', minSelect: 0, maxSelect: 2,
        modifiers: { create: [{ name: 'شوت إضافي', price: 575 }, { name: 'حليب شوفان', price: 300 }, { name: 'بدون سكر', price: 0 }] },
      },
    });
    for (const productId of [f.productId, f.smallId, f.largeId]) {
      await c.prisma.productModifierGroup.create({ data: { productId, groupId: group.id } });
    }
    await c.prisma.promotion.create({ data: { companyId: f.companyId, name: 'القهوة 10%', kind: 'PERCENT', value: 10, categoryIds: [f.categoryId], productIds: [f.largeId] } });

    // تشغيل غير متزامن: الخادم في العملية نفسها يجب أن يبقى يرد على الكاشير أثناء الاختبار
    const flutter = process.platform === 'win32' ? 'flutter.bat' : 'flutter';
    code = await new Promise<number>((resolve) => {
      const child = spawn(flutter, ['test', 'test/live/live_sync_test.dart', '-r', 'expanded'], {
        cwd: join(__dirname, '..', '..', 'cashier_app'),
        stdio: 'inherit',
        shell: process.platform === 'win32',
        env: {
          ...process.env,
          LIVE_SERVER: c.base,
          LIVE_DEVICE_ID: f.deviceId,
          LIVE_TOKEN: f.deviceHeaders.authorization.replace('Bearer ', ''),
          LIVE_OWNER_TOKEN: f.ownerToken,
          LIVE_USER_ID: f.ownerId,
          LIVE_BRANCH_ID: f.branchId,
        },
      });
      child.on('exit', (n) => resolve(n ?? 1));
      child.on('error', () => resolve(1));
    });
  } finally {
    await cleanup(c.prisma, f);
    await c.close();
  }
  process.exit(code);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
