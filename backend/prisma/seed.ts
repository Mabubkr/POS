/**
 * بيانات تجريبية: شركة، فرع، كاشير، جهاز، ومنيو صغير.
 * التشغيل:  npm run seed
 * يطبع في النهاية معرّف الجهاز ورمزه لاستخدامهما في تطبيق الكاشير.
 */
import { PrismaClient } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';

const prisma = new PrismaClient();
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function main() {
  const company = await prisma.company.create({
    data: { name: 'مطاعم التجربة', nameEn: 'Demo Restaurants', vatNumber: '300000000000003' },
  });

  const branch = await prisma.branch.create({
    data: { companyId: company.id, name: 'فرع العليا', city: 'الرياض' },
  });

  const cashierRole = await prisma.role.create({
    data: {
      companyId: company.id,
      name: 'كاشير',
      permissions: ['orders.create', 'orders.pay', 'shift.open', 'shift.close'],
    },
  });
  const managerRole = await prisma.role.create({
    data: {
      companyId: company.id,
      name: 'مشرف',
      permissions: ['*'],
    },
  });

  // ملاحظة: SHA-256 للـ PIN مقبول للتجربة فقط؛ في الإنتاج نستخدم bcrypt/argon2
  const cashier = await prisma.user.create({
    data: {
      companyId: company.id,
      roleId: cashierRole.id,
      name: 'أحمد',
      pinHash: sha256('1234'),
      branches: { create: { branchId: branch.id } },
    },
  });
  await prisma.user.create({
    data: {
      companyId: company.id,
      roleId: managerRole.id,
      name: 'سارة (مشرفة)',
      pinHash: sha256('9999'),
      branches: { create: { branchId: branch.id } },
    },
  });

  const token = randomBytes(24).toString('hex');
  const device = await prisma.device.create({
    data: { branchId: branch.id, type: 'CASHIER', name: 'كاشير 1', apiTokenHash: sha256(token) },
  });

  const burgers = await prisma.category.create({
    data: { companyId: company.id, name: 'برجر', nameEn: 'Burgers', sortOrder: 1 },
  });
  const drinks = await prisma.category.create({
    data: { companyId: company.id, name: 'مشروبات', nameEn: 'Drinks', sortOrder: 2 },
  });

  const size = await prisma.modifierGroup.create({
    data: {
      companyId: company.id,
      name: 'الحجم',
      minSelect: 1,
      maxSelect: 1,
      modifiers: {
        create: [
          { name: 'عادي', price: 0 },
          { name: 'كبير', price: 500 },
        ],
      },
    },
  });

  const products = [
    { categoryId: burgers.id, name: 'برجر لحم', price: 2800, kitchenStation: 'مشويات' },
    { categoryId: burgers.id, name: 'برجر دجاج', price: 2500, kitchenStation: 'مشويات' },
    { categoryId: burgers.id, name: 'بطاطس', price: 900, kitchenStation: 'مقلي' },
    { categoryId: drinks.id, name: 'بيبسي', price: 500, kitchenStation: 'مشروبات' },
    { categoryId: drinks.id, name: 'عصير برتقال', price: 1200, kitchenStation: 'مشروبات' },
  ];
  for (const p of products) {
    const created = await prisma.product.create({ data: { companyId: company.id, ...p } });
    if (p.categoryId === drinks.id) {
      await prisma.productModifierGroup.create({
        data: { productId: created.id, groupId: size.id },
      });
    }
  }

  for (let i = 1; i <= 8; i++) {
    await prisma.diningTable.create({
      data: { branchId: branch.id, name: `T${i}`, area: 'الصالة', posX: (i - 1) % 4, posY: Math.floor((i - 1) / 4) },
    });
  }

  console.log('\n✔ Seed complete');
  console.log('  Cashier PIN : 1234  (user: %s)', cashier.name);
  console.log('  Manager PIN : 9999');
  console.log('  DEVICE_ID   : %s', device.id);
  console.log('  DEVICE_TOKEN: %s', token);
  console.log('  (احفظ الرمز الآن — لا يُخزَّن إلا مشفّرًا)\n');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
