// بيانات عرض: مشتريات نقدية بانتظار المراجعة في شركة مستخدم QA (للتحقق البصري)
const { PrismaClient } = require('../../backend/node_modules/@prisma/client');
const { randomUUID } = require('crypto');
const { createPetty } = require('../../backend/dist/supply/petty');
const auth = require('../.qa-catalog/auth.local.json');

(async () => {
  const prisma = new PrismaClient();
  const user = await prisma.user.findFirst({ where: { email: auth.roles.admin.username } });
  let shift = await prisma.shift.findFirst({ where: { branch: { companyId: user.companyId } }, orderBy: { openedAt: 'desc' } });
  if (!shift) {
    const device = await prisma.device.findFirst({ where: { branch: { companyId: user.companyId }, type: 'CASHIER' } });
    const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
    shift = await prisma.shift.create({ data: { id: randomUUID(), branchId: device.branchId, deviceId: device.id, userId: user.id, openedAt: new Date(), openingCash: 50000, businessDate: today } });
  }
  const items = await prisma.inventoryItem.findMany({ where: { companyId: user.companyId, isActive: true }, take: 2 });
  const id = randomUUID();
  await prisma.$transaction(async (tx) => {
    await tx.cashMovement.create({
      data: { id, branchId: shift.branchId, deviceId: shift.deviceId, shiftId: shift.id, userId: user.id, type: 'OUT', reason: 'PETTY_PURCHASE', amount: 34500, note: 'بقالة الحي', createdAt: new Date(), businessDate: shift.businessDate },
    });
    await createPetty(tx, { id, companyId: user.companyId, branchId: shift.branchId, shiftId: shift.id, userId: user.id, amount: 34500, createdAt: new Date(), businessDate: shift.businessDate },
      { vendorName: 'بقالة الحي', lines: [{ itemId: items[0].id, quantity: '2000', total: 24500 }, { itemId: items[1].id, quantity: '500', total: 10000 }] });
  });
  const fr = await prisma.supplyRequest.count({ where: { companyId: user.companyId, franchiseeId: { not: null }, invoiceNumber: { not: null } } });
  console.log(JSON.stringify({ petty: id, franchiseInvoices: fr }));
  await prisma.$disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
