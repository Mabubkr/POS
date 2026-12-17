import { Prisma, PrismaClient } from '@prisma/client';
import { can } from '../auth/permissions';

/**
 * سلامة الطلب (م4): الخادم يقبل طلبات الجهاز كما هي لأن البيع تمّ فعلًا (وقد يكون بدون إنترنت)،
 * لكنه يقارنها بالمنيو والصلاحيات ويُسجّل ما يخالفها لتراجعه الإدارة:
 *  • سعر صنف أقل من سعر المنيو للفرع ونوع الطلب ومزود التوصيل (+ الإضافات).
 *  • صنف أو إضافة غير موجودة في المنشأة.
 *  • خصم أو إلغاء أو مرتجع بموافقة من لا يملك الصلاحية، أو خصم يدوي بلا موافق.
 * الأسعار الأعلى من المنيو لا تُنبَّه (لا خسارة)، والمرتجعات تُقارن بأصلها لا بالمنيو الحالي.
 */

export type FlagKind =
  | 'PRICE_BELOW_MENU' | 'UNKNOWN_PRODUCT' | 'UNKNOWN_MODIFIER'
  | 'DISCOUNT_UNAUTHORIZED' | 'DISCOUNT_NO_APPROVER' | 'VOID_UNAUTHORIZED' | 'REFUND_UNAUTHORIZED' | 'UNKNOWN_USER'
  | 'ZATCA_UNSIGNED';

export const FLAG_LABEL: Record<FlagKind, string> = {
  PRICE_BELOW_MENU: 'سعر أقل من المنيو',
  UNKNOWN_PRODUCT: 'صنف غير موجود',
  UNKNOWN_MODIFIER: 'إضافة غير موجودة',
  DISCOUNT_UNAUTHORIZED: 'خصم بموافقة بلا صلاحية',
  DISCOUNT_NO_APPROVER: 'خصم يدوي بلا موافق',
  VOID_UNAUTHORIZED: 'إلغاء بموافقة بلا صلاحية',
  REFUND_UNAUTHORIZED: 'مرتجع بموافقة بلا صلاحية',
  UNKNOWN_USER: 'موظف غير موجود',
  ZATCA_UNSIGNED: 'فاتورة لم تُرسل للهيئة',
};

export interface Flag {
  kind: FlagKind;
  amount: number;
  text: string;
  detail?: Record<string, unknown>;
}

interface OrderIn {
  status: string;
  type: string;
  createdAt: string;
  userId: string;
  deliveryProviderId?: string | null;
  discount: number;
  discountById?: string | null;
  promotions?: unknown;
  voidedById?: string | null;
  items: { productId: string; nameSnapshot: string; quantity: number; unitPrice: number; measureUnitPrice?: number | null; modifiers?: { id: string; name?: string; price?: number }[] | null }[];
}

type Db = PrismaClient | Prisma.TransactionClient;
const sar = (h: number) => `${(h / 100).toFixed(2)} ر.س`;

export async function orderFlags(db: Db, ctx: { companyId: string; branchId: string }, o: OrderIn): Promise<Flag[]> {
  const flags: Flag[] = [];
  const at = new Date(o.createdAt);

  // ───── الأصناف والأسعار ─────
  const productIds = [...new Set(o.items.map((i) => i.productId))];
  const modIds = [...new Set(o.items.flatMap((i) => (i.modifiers ?? []).map((m) => m.id)).filter(Boolean))];
  const [products, mods, provider] = await Promise.all([
    db.product.findMany({
      where: { companyId: ctx.companyId, id: { in: productIds } },
      select: {
        id: true, price: true, updatedAt: true, measureUnit: true,
        branchPrices: { where: { branchId: ctx.branchId }, select: { price: true } },
        channelPrices: { where: { orderType: o.type as never }, select: { providerId: true, price: true } },
      },
    }),
    modIds.length
      ? db.modifier.findMany({ where: { id: { in: modIds }, group: { companyId: ctx.companyId } }, select: { id: true, price: true } })
      : Promise.resolve([]),
    o.deliveryProviderId
      ? db.deliveryProvider.findFirst({ where: { id: o.deliveryProviderId, companyId: ctx.companyId }, select: { id: true, markupBp: true } })
      : Promise.resolve(null),
  ]);
  const byId = new Map(products.map((p) => [p.id, p]));
  const modPrice = new Map(mods.map((m) => [m.id, m.price]));

  const unknown = o.items.filter((i) => !byId.has(i.productId));
  if (unknown.length) {
    flags.push({
      kind: 'UNKNOWN_PRODUCT',
      amount: unknown.reduce((t, i) => t + i.unitPrice * i.quantity, 0),
      text: `أصناف لا توجد في المنيو: ${unknown.map((i) => `«${i.nameSnapshot}»`).join('، ')}`,
      detail: { items: unknown.map((i) => ({ productId: i.productId, name: i.nameSnapshot, unitPrice: i.unitPrice, quantity: i.quantity })) },
    });
  }
  const badMods = o.items.flatMap((i) => (i.modifiers ?? []).filter((m) => !modPrice.has(m.id)).map((m) => ({ item: i.nameSnapshot, ...m })));
  if (badMods.length) {
    flags.push({
      kind: 'UNKNOWN_MODIFIER',
      amount: 0,
      text: `إضافات لا توجد في المنيو: ${badMods.map((m) => `«${m.name ?? m.id}» على ${m.item}`).join('، ')}`,
      detail: { modifiers: badMods },
    });
  }

  // المرتجع يأخذ أسعار طلبه الأصلي (قد تكون تغيّرت في المنيو بعد البيع)
  if (o.status !== 'REFUNDED') {
    const under: { name: string; quantity: number; unitPrice: number; expected: number; recentChange: boolean }[] = [];
    for (const i of o.items) {
      const p = byId.get(i.productId);
      if (!p) continue;
      // نفس ترتيب الكاشير (channelPrice): سعر المزود ← سعر نوع الطلب ← سعر الفرع (+ زيادة المزود)
      const base = p.branchPrices[0]?.price ?? p.price;
      const exact = provider ? p.channelPrices.find((c) => c.providerId === provider.id)?.price : undefined;
      const byType = p.channelPrices.find((c) => c.providerId === null)?.price;
      const channel = exact ?? byType ?? (provider && provider.markupBp > 0 ? Math.round((base * (10000 + provider.markupBp)) / 10000) : base);
      // صنف بالقياس (التجزئة): سعره في المنيو لكل كيلو، فيُقارن سعر الكيلو في السطر لا سعر الجزء.
      // ملصق السعر (بلا سعر كيلو في السطر) سعره ما طبعه الميزان ولا يُقارن.
      if (p.measureUnit) {
        if (i.measureUnitPrice != null && i.measureUnitPrice < channel) {
          under.push({ name: i.nameSnapshot, quantity: 1, unitPrice: i.measureUnitPrice, expected: channel, recentChange: Math.abs(+p.updatedAt - +at) < 48 * 3600_000 });
        }
        continue;
      }
      const mod = (i.modifiers ?? []).reduce((t, m) => t + (modPrice.get(m.id) ?? 0), 0);
      const expected = channel + mod;
      if (i.unitPrice < expected) {
        under.push({
          name: i.nameSnapshot, quantity: i.quantity, unitPrice: i.unitPrice, expected,
          // تعديل الصنف قريبًا من وقت البيع: قد يكون الجهاز على منيو أقدم
          recentChange: Math.abs(+p.updatedAt - +at) < 48 * 3600_000,
        });
      }
    }
    if (under.length) {
      const amount = under.reduce((t, u) => t + (u.expected - u.unitPrice) * u.quantity, 0);
      const recent = under.some((u) => u.recentChange);
      flags.push({
        kind: 'PRICE_BELOW_MENU',
        amount,
        text:
          under.map((u) => `${u.name}: ${sar(u.unitPrice)} بدل ${sar(u.expected)}${u.quantity > 1 ? ` × ${u.quantity}` : ''}`).join('، ') +
          (recent ? ' — عُدّل الصنف خلال يومين من البيع، فقد يكون الجهاز على منيو أقدم' : ''),
        detail: { items: under },
      });
    }
  }

  // ───── الموظفون والموافقات (بصلاحياتهم الحالية) ─────
  const ids = [...new Set([o.userId, o.discountById, o.voidedById].filter((x): x is string => !!x))];
  const users = await db.user.findMany({
    where: { id: { in: ids }, companyId: ctx.companyId },
    select: { id: true, name: true, isActive: true, role: { select: { permissions: true } } },
  });
  const user = new Map(users.map((u) => [u.id, u]));
  if (!user.has(o.userId)) {
    flags.push({ kind: 'UNKNOWN_USER', amount: 0, text: 'الطلب باسم موظف لا يوجد في المنشأة', detail: { userId: o.userId } });
  }
  const approval = (id: string | null | undefined, perm: string) => {
    const u = id ? user.get(id) : undefined;
    if (!u) return 'الموافق لا يوجد في المنشأة';
    if (!can(u.role?.permissions ?? [], [perm])) return `${u.name} لا يملك الصلاحية`;
    if (!u.isActive) return `${u.name} حسابه موقوف`;
    return null;
  };

  const promos = Array.isArray(o.promotions) ? (o.promotions as { amount?: number }[]) : [];
  if (o.discount > 0) {
    if (o.discountById) {
      const why = approval(o.discountById, 'orders.discount');
      if (why) flags.push({ kind: 'DISCOUNT_UNAUTHORIZED', amount: o.discount, text: `خصم ${sar(o.discount)}: ${why}`, detail: { approverId: o.discountById } });
    } else if (!promos.length) {
      // خصم بلا عرض تلقائي ولا موافق: الكاشير لا يسمح بهذا
      flags.push({ kind: 'DISCOUNT_NO_APPROVER', amount: o.discount, text: `خصم ${sar(o.discount)} بلا عرض ولا موافق` });
    }
  }
  if (o.status === 'VOIDED') {
    const why = approval(o.voidedById, 'orders.void');
    if (why) flags.push({ kind: 'VOID_UNAUTHORIZED', amount: 0, text: `إلغاء الطلب: ${why}`, detail: { approverId: o.voidedById ?? null } });
  }
  if (o.status === 'REFUNDED') {
    const why = approval(o.voidedById, 'orders.refund');
    if (why) flags.push({ kind: 'REFUND_UNAUTHORIZED', amount: 0, text: `المرتجع: ${why}`, detail: { approverId: o.voidedById ?? null } });
  }
  return flags;
}

/** يحفظ التنبيهات (مرة واحدة لكل نوع في الطلب) — لا يوقف المزامنة أبدًا */
export async function recordOrderFlags(db: Db, ctx: { companyId: string; branchId: string }, orderId: string, o: OrderIn) {
  try {
    const flags = await orderFlags(db, ctx, o);
    if (!flags.length) return 0;
    const r = await db.orderFlag.createMany({
      data: flags.map((f) => ({
        companyId: ctx.companyId, branchId: ctx.branchId, orderId, userId: o.userId,
        kind: f.kind, amount: f.amount, text: f.text, detail: (f.detail ?? undefined) as Prisma.InputJsonValue | undefined,
      })),
      skipDuplicates: true,
    });
    return r.count;
  } catch {
    return 0;
  }
}
