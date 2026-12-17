import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { reasonsOf } from '../org/reasons';
import { PaymentMethod, Prisma } from '@prisma/client';
import { ensureTenders } from '../org/tenders';
import { CASH_REASONS } from '../org/cash';
import { createPetty, PETTY_REASON } from '../supply/petty';
import { sellerOf } from '../org/seller';
import { applyDueTransfers } from '../org/ownership';
import { branchToken, deviceNumber, invoiceTemplate } from '../org/invoice-number';
import { businessDateOf } from '../org/business-day';
import { BusinessDayService } from '../days/business-day.service';
import { PrismaService } from '../prisma/prisma.service';
import { ZatcaService } from '../zatca/zatca.service';
import { certificateFromToken, certificateVat } from '../zatca/signer';
import { PIN_ITERATIONS } from '../auth/pin';
import { OrderPostService } from './order-post.service';
import { StockService } from '../inventory/stock.service';
import { DeviceContext } from '../auth/device-auth.guard';
import { InvalidItem, SyncCashMovementDto, SyncOrderDto, SyncPushDto } from './sync.dto';
import { recordError } from '../platform/errors';
import { branchCutoffs } from '../org/cutoff';
import { countryOf } from '../org/countries';
import { measuredLineError } from '../retail/measure';
import { companyState } from '../auth/access';

/** يوم عمل الفرع: بدايته بالدقائق بعد منتصف الليل، ومنطقته الزمنية */
type DayRule = { minutes: number; tz: string };

export type OrderSyncResult =
  | { id: string; result: 'accepted' | 'duplicate' }
  | { id: string; result: 'rejected'; reason: string };

@Injectable()
export class SyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly zatca: ZatcaService,
    private readonly stock: StockService,
    private readonly days: BusinessDayService,
    private readonly post: OrderPostService,
  ) {}

  /** بداية يوم العمل للمنشأة (تُحفظ دقيقة واحدة) */
  /** طرق دفع المنشأة (ذاكرة قصيرة: الدفعة الواحدة فيها عشرات الطلبات) */
  private tenderCache = new Map<string, { at: number; list: { id: string; code: string; kind: PaymentMethod }[] }>();
  private async tendersOf(companyId: string) {
    const hit = this.tenderCache.get(companyId);
    if (hit && Date.now() - hit.at < 60_000) return hit.list;
    await ensureTenders(this.prisma, companyId);
    const list = await this.prisma.tender.findMany({ where: { companyId }, select: { id: true, code: true, kind: true } });
    this.tenderCache.set(companyId, { at: Date.now(), list });
    return list;
  }

  private transferCheck = new Map<string, number>();

  /** ح-04: علامة تغيّر المنيو للمنشأة (ذاكرة 10 ثوانٍ: آلاف الدفعات في الدقيقة لا تقرأها كل مرة) */
  private stamps = new Map<string, { at: number; v: string }>();
  async menuStamp(companyId: string) {
    const c = this.stamps.get(companyId);
    if (c && Date.now() - c.at < 10_000) return c.v;
    const co = await this.prisma.company.findUnique({ where: { id: companyId }, select: { menuChangedAt: true } });
    const v = co?.menuChangedAt?.toISOString() ?? '0';
    this.stamps.set(companyId, { at: Date.now(), v });
    return v;
  }

  /** يوم عمل فرع الجهاز: بدايته (إعداد الفرع، وإلا المنشأة) ومنطقته الزمنية */
  private async cutoffOf(companyId: string, branchId: string): Promise<DayRule> {
    const c = await branchCutoffs(this.prisma, companyId);
    return { minutes: c.of(branchId), tz: c.tz(branchId) };
  }

  /**
   * المنيو الكامل للفرع: السحابة هي المرجع للمنيو والأسعار.
   * سعر الفرع (BranchPrice) يتقدّم على السعر الافتراضي.
   */
  async getMenu(device: DeviceContext) {
    // العلامة قبل القراءة: تعديل أثناء القراءة يغيّرها فيسحب الجهاز مرة أخرى (لا يفوته)
    const stamp = await this.menuStamp(device.companyId);
    await ensureTenders(this.prisma, device.companyId);
    // نقل ملكية حلّ تاريخه: الإيصال يُطبع باسم المالك الجديد ورقمه الضريبي
    // (مرة في الدقيقة لكل منشأة: 1000 جهاز يسحب المنيو كل 5 دقائق)
    const lastApply = this.transferCheck.get(device.companyId) ?? 0;
    if (Date.now() - lastApply > 60_000) {
      this.transferCheck.set(device.companyId, Date.now());
      await applyDueTransfers(this.prisma, device.companyId);
    }
    // التجزئة (خاصية بالطلب): الباركودات وصيغ ملصقات الموازين فقط للمنشأة المفعّلة لها، فمنيو المطاعم كما هو
    const retail = (await companyState(this.prisma, device.companyId)).features.includes('retail');
    const retailQuery = () =>
      Promise.all([
        this.prisma.productBarcode.findMany({ where: { companyId: device.companyId }, select: { productId: true, code: true, packQty: true } }),
        this.prisma.scaleLabelFormat.findMany({
          where: { companyId: device.companyId, isActive: true },
          select: { id: true, prefix: true, identityLength: true, valueKind: true, valueLength: true, valueDecimals: true, priceCheckDigit: true },
        }),
      ]).then(([barcodes, labelFormats]) => ({ barcodes, labelFormats }));
    const [branch, categories, products, modifierGroups, tables, users, promotions, voidReasons, returnReasons, retailData] =
      await Promise.all([
        this.prisma.branch.findUniqueOrThrow({
          where: { id: device.branchId },
          include: { company: true, franchisee: true, region: { select: { code: true } } },
        }),
        this.prisma.category.findMany({
          where: { companyId: device.companyId, isActive: true },
          orderBy: { sortOrder: 'asc' },
        }),
        this.prisma.product.findMany({
          where: { companyId: device.companyId, isActive: true },
          include: {
            branchPrices: { where: { branchId: device.branchId } },
            modifierGroups: { orderBy: { sortOrder: 'asc' } },
            channelPrices: true,
          },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        }),
        this.prisma.modifierGroup.findMany({
          where: { companyId: device.companyId },
          include: { modifiers: { where: { isActive: true } } },
        }),
        this.prisma.diningTable.findMany({
          where: { branchId: device.branchId },
        }),
        this.prisma.user.findMany({
          where: {
            companyId: device.companyId,
            isActive: true,
            branches: { some: { branchId: device.branchId } },
          },
          select: {
            id: true,
            name: true,
            pinHash: true,
            branches: { where: { branchId: device.branchId }, select: { pinKey: true } },
            role: { select: { name: true, permissions: true } },
          },
        }),
        // العروض السارية والقادمة لهذا الفرع (الجهاز يطبّقها محليًا بحسب التاريخ والوقت)
        this.prisma.promotion.findMany({
          where: {
            companyId: device.companyId,
            isActive: true,
            OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }],
          },
          orderBy: { createdAt: 'asc' },
        }),
        // أسباب الإلغاء والمرتجع من لوحة التحكم (تُحفظ على الجهاز للعمل دون إنترنت)
        reasonsOf(this.prisma, device.companyId, 'ORDER_VOID'),
        reasonsOf(this.prisma, device.companyId, 'ORDER_RETURN'),
        retail ? retailQuery() : Promise.resolve(null),
      ]);
    const country = countryOf(branch.countryCode);

    return {
      serverTime: new Date().toISOString(),
      menuStamp: stamp,
      reasons: {
        ORDER_VOID: voidReasons.map((r) => ({ code: r.code, label: r.label, requiresNote: r.requiresNote })),
        ORDER_RETURN: returnReasons.map((r) => ({ code: r.code, label: r.label, requiresNote: r.requiresNote })),
      },
      // فرع الامتياز: الإيصال باسم شركة الامتياز ورقمها الضريبي (الشعار والعلامة التجارية للمنشأة)
      store: {
        companyName: sellerOf(branch).name, // البائع القانوني
        companyNameEn: sellerOf(branch).nameEn,
        brandName: branch.company.name, // العلامة التجارية
        brandNameEn: branch.company.nameEn,
        branchNameEn: branch.nameEn,
        dayCutoffMinutes: branch.dayCutoffMinutes ?? branch.company.dayCutoffMinutes, // بداية يوم العمل (الفرع ثم المنشأة)
        orderTypes: branch.company.orderTypes, // أنواع الطلب المفعّلة، والأول افتراضي
        blindCashCount: branch.company.blindCashCount, // لا يُعرض النقد المتوقع قبل العدّ عند الإغلاق
        keepOrderType: branch.company.keepOrderType, // القناة تبقى على آخر اختيار بعد الطلب
        loyaltyEnabled: branch.company.loyaltyEnabled, // الكاشير يطلب جوال العميل لتسجيل نقاطه
        driveThruPlateRequired: branch.company.driveThruPlateRequired, // رقم السيارة إلزامي في الدرايف ثرو
        logoUrl: branch.company.logoUrl,
        vatNumber: sellerOf(branch).vatNumber,
        crNumber: sellerOf(branch).crNumber,
        branchName: branch.name,
        branchAddress: branch.address,
        // رقم الفاتورة: الجهاز يعوّض {SEQ} بتسلسله، ويكمل من آخر رقم وصل للخادم (بعد إعادة التثبيت)
        invoiceTemplate: invoiceTemplate(branch.company.invoiceNumberFormat, {
          region: branch.region?.code ?? null, branch: branchToken(branch),
          device: await deviceNumber(this.prisma, device.deviceId, device.branchId),
        }),
        lastInvoiceSeq: (await this.prisma.order.aggregate({ where: { deviceId: device.deviceId }, _max: { invoiceSeq: true } }))._max.invoiceSeq ?? 0,
        // الفوترة الإلكترونية للهيئة في فروع السعودية فقط
        zatca: country.zatca ? await this.zatcaForDevice(device.deviceId, branch) : null,
        // الدولة: العملة على الإيصال والشاشات، ونسبة الضريبة في عناوينها، والمنطقة الزمنية
        country: {
          code: country.code, currency: country.currency, symbolAr: country.symbolAr, symbolEn: country.symbolEn,
          decimals: country.decimals, timezone: branch.timezone, taxRateBp: branch.taxRateBp ?? country.defaultTaxBp ?? 0, zatca: country.zatca,
        },
      },
      categories,
      products: products
        .map(({ branchPrices, modifierGroups: links, channelPrices, ...p }) => {
          const override = branchPrices[0];
          return {
            ...p,
            price: override?.price ?? p.price,
            // نسبة ضريبة الفرع (خارج السعودية) للأصناف الخاضعة؛ المعفى يبقى معفى
            taxRateBp: branch.taxRateBp != null && p.taxRateBp > 0 ? branch.taxRateBp : p.taxRateBp,
            isAvailable: override?.isAvailable ?? true,
            modifierGroupIds: links.map((l) => l.groupId),
            // أسعار حسب نوع الطلب ومزود التوصيل
            channelPrices: channelPrices.map((c) => ({ orderType: c.orderType, providerId: c.providerId, price: c.price })),
          };
        })
        .filter((p) => p.isAvailable)
        // المقاس يظهر تحت منتجه الأب فقط، والأب ذو المقاسات يختفي إن لم يبقَ له مقاس متاح
        .filter((p, _i, all) => p.parentId
          ? all.some((x) => x.id === p.parentId)
          : !products.some((x) => x.parentId === p.id) || all.some((x) => x.parentId === p.id)),
      modifierGroups,
      retail: retailData,
      tables,
      // رمز الكاشير: مفتاح الفرع (PBKDF2) — والصيغة القديمة لمن لم يُعَد تعيين رمزه بعد
      users: users.map(({ pinHash, branches, ...u }) => {
        const pinKey = branches[0]?.pinKey ?? null;
        return { ...u, pinKey, pinHash: pinKey ? null : pinHash };
      }),
      pin: { salt: branch.pinSalt, iterations: PIN_ITERATIONS },
      promotions: promotions
        .filter((p) => p.branchIds.length === 0 || p.branchIds.includes(device.branchId))
        .map((p) => ({
          id: p.id, name: p.name, nameEn: p.nameEn, kind: p.kind, value: p.value, buyQty: p.buyQty, getQty: p.getQty,
          productIds: p.productIds, categoryIds: p.categoryIds, sizeNames: p.sizeNames, orderTypes: p.orderTypes,
          startsAt: p.startsAt, endsAt: p.endsAt, days: p.days, fromMinute: p.fromMinute, toMinute: p.toMinute, maxUnits: p.maxUnits,
        })),
      // طرق الدفع المفعّلة بترتيبها (الأزرار في الكاشير)
      tenders: await this.prisma.tender.findMany({
        where: { companyId: device.companyId, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, code: true, name: true, nameEn: true, kind: true, requiresRef: true },
      }),
      deliveryProviders: await this.prisma.deliveryProvider.findMany({
        where: { companyId: device.companyId, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, markupBp: true },
      }),
    };
  }

  /**
   * استقبال ما سجّله الجهاز أثناء عمله (متصلًا أو بدون إنترنت).
   * العملية Idempotent: إعادة إرسال نفس الطلب (نفس UUID) لا تُنشئ نسخة ثانية،
   * فيستطيع الجهاز إعادة المحاولة بأمان عند انقطاع الاتصال.
   */
  /**
   * توقيع الفواتير على الجهاز (ح1-4): المفتاح العام المسجّل للجهاز (يوقّع الجهاز فقط إن طابق مفتاحه)،
   * والبائع كما يظهر في الفاتورة، ومستندات قديمة تنتظر توقيعه.
   */
  private async zatcaForDevice(deviceId: string, branch: Parameters<typeof sellerOf>[0] & {
    street: string | null; buildingNumber: string | null; district: string | null; city: string | null; postalCode: string | null;
  }) {
    const dev = await this.prisma.device.findUnique({
      where: { id: deviceId },
      select: { zatcaKeyOnDevice: true, zatcaDeviceKey: true, zatcaStatus: true, zatcaEnv: true, zatcaToken: true },
    });
    if (!dev?.zatcaKeyOnDevice || !dev.zatcaDeviceKey || dev.zatcaStatus !== 'ACTIVE') return null;
    const c = sellerOf(branch);
    // بوابة المطورين تصدر شهادة إنتاج تجريبية ثابتة برقم ضريبي تجريبي، وترفض أي فاتورة برقم غيره
    // (certificate-permissions) — في التجربة فقط نوقّع برقم الشهادة
    let sandboxVat: string | null = null;
    try {
      if (dev.zatcaEnv === 'SANDBOX' && dev.zatcaToken) sandboxVat = certificateVat(certificateFromToken(dev.zatcaToken));
    } catch {
      sandboxVat = null;
    }
    return {
      deviceKey: dev.zatcaDeviceKey,
      seller: {
        name: c.name, vatNumber: sandboxVat ?? c.vatNumber ?? '', crNumber: c.crNumber ?? null,
        street: branch.street, buildingNumber: branch.buildingNumber, district: branch.district, city: branch.city, postalCode: branch.postalCode,
      },
      backlog: await this.zatca.backlogFor(deviceId),
    };
  }

  /**
   * ح-02: دفعات كبيرة (أجهزة عادت بعد انقطاع) تُعالج أربعًا في وقت واحد لكل نسخة خادم. الزائد يُرد عليه فورًا
   * «مشغول» فيعيد الجهاز المحاولة بعد 15 ثانية — بدل أن تتكدّس مئات الدفعات فتبطؤ مبيعات بقية الفروع
   * وتتجاوز مهلة الأجهزة فتعيد إرسالها (عاصفة إعادة إرسال).
   */
  private bigActive = 0;
  private readonly bigMax = Math.max(1, Number(process.env.SYNC_BIG_BATCHES ?? 4));

  async push(device: DeviceContext, dto: SyncPushDto, invalid?: { shifts: InvalidItem[]; orders: InvalidItem[]; cashMovements: InvalidItem[] }) {
    if (dto.orders.length <= 10) return this.pushNow(device, dto, invalid);
    if (this.bigActive >= this.bigMax) {
      throw new ServiceUnavailableException('الخادم يزامن دفعات كبيرة الآن — يعيد الجهاز الإرسال تلقائيًا بعد قليل');
    }
    this.bigActive++;
    try {
      return await this.pushNow(device, dto, invalid);
    } finally {
      this.bigActive--;
    }
  }

  private async pushNow(device: DeviceContext, dto: SyncPushDto, invalid?: { shifts: InvalidItem[]; orders: InvalidItem[]; cashMovements: InvalidItem[] }) {
    const cutoff = await this.cutoffOf(device.companyId, device.branchId);
    const dayCloses: { date: Date; at: Date }[] = [];
    for (const s of dto.shifts) {
      const owner = await this.prisma.shift.findUnique({
        where: { id: s.id },
        select: { deviceId: true, businessDate: true, countCorrectedAt: true },
      });
      // لا نسمح لجهاز بتعديل وردية جهاز آخر
      if (owner && owner.deviceId !== device.deviceId) continue;

      const data = {
        closedAt: s.closedAt ? new Date(s.closedAt) : null,
        // نقد صُحّح من لوحة التحكم لا يعود لرقم الجهاز إن أعاد إرسال الوردية
        ...(owner?.countCorrectedAt ? {} : { closingCash: s.closingCash ?? null }),
        expectedCash: s.expectedCash ?? null,
        endsDay: s.endsDay === true,
      };
      // يوم الوردية: بعد إقفال اليوم بآخر وردية، أي وردية تُفتح بعده تتبع اليوم التالي ولو قبل بداية اليوم
      const businessDate = owner?.businessDate ?? (await this.days.shiftDate(device.branchId, new Date(s.openedAt), cutoff.minutes, cutoff.tz));
      await this.prisma.shift.upsert({
        where: { id: s.id },
        create: {
          id: s.id,
          branchId: device.branchId,
          deviceId: device.deviceId,
          userId: s.userId,
          openedAt: new Date(s.openedAt),
          openingCash: s.openingCash,
          businessDate,
          ...data,
        },
        update: data,
      });
      if (!owner) await this.days.touch(device.companyId, device.branchId, businessDate);
      // إغلاق آخر وردية في اليوم = طلب إقفال يوم العمل (يُقفل فور إغلاق باقي الورديات ووصول الطلبات)
      if (s.endsDay && s.closedAt) dayCloses.push({ date: businessDate, at: new Date(s.closedAt) });
    }

    // أيام العمل التي تغيّرت في هذه الدفعة: تُحدَّث لقطة اليوم المقفل وتجميعاته مرة واحدة لكل يوم،
    // لا لكل طلب (جهاز عاد بعد انقطاع بمئات الطلبات ليوم مقفل)
    const touched: Touched = new Map();
    const orders: OrderSyncResult[] = [];
    // ح-02: الدفعة العادية (طلبات قليلة) تُعالج فورًا؛ الكبيرة تُحفظ ويُرد عليها، ومعالجتها في الخلفية
    const inline = dto.orders.length <= 10;
    for (const o of dto.orders) {
      orders.push(await this.pushOrder(device, o, cutoff, touched, inline));
    }
    if (!inline) this.post.kick();

    // حركات النقد: بعد الورديات (تتبع وردية الجهاز نفسه ويومها)
    const cashMovements: { id: string; result: 'accepted' | 'duplicate' | 'rejected'; reason?: string }[] = [];
    for (const m of dto.cashMovements ?? []) {
      cashMovements.push(await this.pushCashMovement(device, m, touched));
    }
    // عناصر لم تجتز التحقق: تُرفض وحدها وتُحفظ للإدارة بنصها (الوردية المخالفة تُسجَّل خطأً للمتابعة)
    for (const x of invalid?.orders ?? []) orders.push({ id: x.id, result: 'rejected', reason: x.reason });
    for (const x of invalid?.cashMovements ?? []) cashMovements.push({ id: x.id, result: 'rejected', reason: x.reason });
    for (const x of invalid?.shifts ?? []) {
      await recordError(this.prisma, { source: 'SERVER', message: `SyncShiftRejected: ${x.reason}`, path: 'sync/push', companyId: device.companyId, detail: JSON.stringify(x.raw).slice(0, 2000) }).catch(() => undefined);
    }
    // تواقيع الجهاز للمستندات المعلّقة من قبل ربطه بمفتاحه
    if (dto.zatcaSignatures?.length) {
      await this.zatca.acceptBacklogSignatures(device.deviceId, dto.zatcaSignatures).catch(() => 0);
    }
    for (const t of touched.values()) await this.days.afterOrderChange(device.companyId, device.branchId, t.date, t.added);
    const asSent = {
      ...dto,
      orders: [...dto.orders, ...((invalid?.orders.map((x) => x.raw) ?? []) as SyncOrderDto[])],
      cashMovements: [...(dto.cashMovements ?? []), ...((invalid?.cashMovements.map((x) => x.raw) ?? []) as SyncCashMovementDto[])],
    };
    await this.noteRejections(device, asSent, orders, cashMovements).catch(() => undefined);
    // مرتجع رُفض لأن طلبه الأصلي لم يصل بعد (جهاز آخر، أو الأصل تأخر): يُعاد تلقائيًا حين يصل الأصل
    await this.retryWaitingRefunds(device.companyId, orders.filter((r) => r.result === 'accepted').map((r) => r.id)).catch(() => undefined);

    // حالة مزامنة الجهاز: ما بقي عليه بعد هذه الدفعة (يظهر في لوحة التحكم وعند إقفال الفترة)
    if (dto.pendingTotal !== undefined) {
      // حركات النقد المرفوضة لا يعيدها الجهاز، فكلها خرجت من قائمة الانتظار
      const settled = orders.filter((r) => r.result !== 'rejected').length + cashMovements.length;
      const remaining = Math.max(0, dto.pendingTotal - settled);
      await this.prisma.device.update({
        where: { id: device.deviceId },
        data: {
          lastSyncAt: new Date(),
          pendingCount: remaining,
          oldestPendingAt: remaining && dto.oldestOutsideBatch ? new Date(dto.oldestOutsideBatch) : null,
        },
      });
    }
    // بعد وصول طلبات الدفعة وتحديث ما بقي على الجهاز: إقفال اليوم بآخر وردية
    for (const c of dayCloses) await this.days.requestClose(device.companyId, device.branchId, c.date, c.at);
    return { serverTime: new Date().toISOString(), menuStamp: await this.menuStamp(device.companyId), orders, cashMovements };
  }

  private async pushCashMovement(device: DeviceContext, m: SyncCashMovementDto, touched: Touched) {
    if (await this.prisma.cashMovement.findUnique({ where: { id: m.id }, select: { id: true } })) {
      return { id: m.id, result: 'duplicate' as const };
    }
    const shift = await this.prisma.shift.findFirst({ where: { id: m.shiftId, deviceId: device.deviceId }, select: { businessDate: true } });
    if (!shift) return { id: m.id, result: 'rejected' as const, reason: 'shift not found on this device' };
    const reasons = Object.keys(m.type === 'OUT' ? CASH_REASONS.OUT : CASH_REASONS.IN);
    if (!reasons.includes(m.reason)) return { id: m.id, result: 'rejected' as const, reason: `reason ${m.reason} is not for ${m.type}` };
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.cashMovement.create({
          data: {
            id: m.id, branchId: device.branchId, deviceId: device.deviceId, shiftId: m.shiftId, userId: m.userId,
            approvedById: m.approvedById ?? null, type: m.type, reason: m.reason, amount: m.amount,
            note: m.note?.trim() || null, reference: m.reference?.trim() || null,
            createdAt: new Date(m.createdAt), businessDate: shift.businessDate,
          },
        });
        // مشتريات نقدية للمخزون: تُسجَّل معها وتدخل المخزون فورًا أو تنتظر المحاسب
        if (m.reason === PETTY_REASON) {
          await createPetty(tx, {
            id: m.id, companyId: device.companyId, branchId: device.branchId, shiftId: m.shiftId, userId: m.userId,
            amount: m.amount, createdAt: new Date(m.createdAt), businessDate: shift.businessDate,
          }, m.purchase);
        }
      }, { timeout: 30_000, maxWait: 10_000 });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return { id: m.id, result: 'duplicate' as const };
      throw e;
    }
    // يوم مقفل: تُحدَّث لقطته وتُحسب حركة متأخرة
    touch(touched, shift.businessDate, 1);
    return { id: m.id, result: 'accepted' as const };
  }

  /** المرتجع: طلب أصلي مدفوع من نفس الفرع، ولا تتجاوز الكميات المرتجعة (مع المرتجعات السابقة) ما بيع */
  private async checkRefund(device: DeviceContext, o: SyncOrderDto): Promise<string | null> {
    if (!o.refundOfId) return 'refund without original order';
    const original = await this.prisma.order.findFirst({
      where: { id: o.refundOfId, companyId: device.companyId, branchId: device.branchId },
      include: { items: true },
    });
    if (!original) return 'refund: original order not found';
    if (original.status !== 'PAID') return `refund: original order is ${original.status}`;
    const previous = await this.prisma.orderItem.findMany({
      where: { order: { refundOfId: original.id, status: 'REFUNDED', id: { not: o.id } } },
    });
    for (const i of o.items) {
      const sold = original.items.filter((x) => x.productId === i.productId).reduce((s, x) => s + x.quantity, 0);
      const done = previous.filter((x) => x.productId === i.productId).reduce((s, x) => s + x.quantity, 0);
      const now = o.items.filter((x) => x.productId === i.productId).reduce((s, x) => s + x.quantity, 0);
      if (done + now > sold) return `refund quantity exceeds sold quantity for ${i.nameSnapshot}`;
    }
    const refunded = await this.prisma.order.aggregate({ where: { refundOfId: original.id, status: 'REFUNDED', id: { not: o.id } }, _sum: { total: true } });
    if ((refunded._sum.total ?? 0) + o.total > original.total) return 'refund amount exceeds the original total';
    return null;
  }

  /**
   * يحفظ ما رُفض (بنصّه الكامل) حتى لا تضيع المبيعة ويظهر للإدارة، ويُغلق المرفوض سابقًا إن قُبل الآن.
   */
  private async noteRejections(
    device: DeviceContext,
    dto: SyncPushDto,
    orders: OrderSyncResult[],
    cash: { id: string; result: string; reason?: string }[],
  ) {
    const items: { kind: 'ORDER' | 'CASH'; id: string; result: string; reason?: string; payload: unknown; orderNumber?: number; total?: number }[] = [
      ...orders.map((r) => {
        const o = dto.orders.find((x) => x.id === r.id)!;
        return { kind: 'ORDER' as const, id: r.id, result: r.result, reason: 'reason' in r ? r.reason : undefined, payload: o, orderNumber: o?.orderNumber, total: o?.total };
      }),
      ...cash.map((r) => {
        const m = (dto.cashMovements ?? []).find((x) => x.id === r.id)!;
        return { kind: 'CASH' as const, id: r.id, result: r.result, reason: r.reason, payload: m, total: m?.amount };
      }),
    ];
    const rejected = items.filter((x) => x.result === 'rejected' && x.payload);
    for (const x of rejected) {
      await this.prisma.syncRejection.upsert({
        where: { kind_refId: { kind: x.kind, refId: x.id } },
        create: {
          companyId: device.companyId, branchId: device.branchId, deviceId: device.deviceId, kind: x.kind, refId: x.id,
          orderNumber: x.orderNumber ?? null, total: x.total ?? null, reason: x.reason ?? 'rejected',
          payload: x.payload as Prisma.InputJsonValue,
        },
        update: { reason: x.reason ?? 'rejected', payload: x.payload as Prisma.InputJsonValue, attempts: { increment: 1 }, lastAt: new Date() },
      });
    }
    const ok = items.filter((x) => x.result !== 'rejected').map((x) => x.id);
    if (ok.length) {
      await this.prisma.syncRejection.updateMany({
        where: { refId: { in: ok }, resolvedAt: null },
        data: { resolvedAt: new Date(), resolution: 'ACCEPTED', resolvedBy: 'الجهاز' },
      });
    }
  }

  /**
   * إعادة معالجة طلب مرفوض بنصّه المحفوظ (بعد إصلاح السبب: إعادة صنف محذوف، تفعيل طريقة دفع…).
   * يُعالَج كأنه وصل من جهازه الأصلي.
   */
  private async retryWaitingRefunds(companyId: string, acceptedIds: string[]) {
    if (!acceptedIds.length) return;
    const waiting = await this.prisma.syncRejection.findMany({
      where: { companyId, kind: 'ORDER', resolvedAt: null, reason: { contains: 'original order not found' } },
      select: { id: true, payload: true },
      take: 200,
    });
    const ids = new Set(acceptedIds);
    for (const w of waiting) {
      const of = (w.payload as { refundOfId?: string } | null)?.refundOfId;
      if (of && ids.has(of)) await this.retryRejection(companyId, w.id, 'تلقائي: وصل الطلب الأصلي');
    }
  }

  async retryRejection(companyId: string, id: string, by: string) {
    const r = await this.prisma.syncRejection.findFirst({ where: { id, companyId } });
    if (!r) return null;
    if (r.resolvedAt) return { ok: r.resolution === 'ACCEPTED', reason: null, rejection: r };
    const device = await this.prisma.device.findUnique({ where: { id: r.deviceId }, select: { id: true, branchId: true, branch: { select: { companyId: true } } } });
    if (!device || device.branch.companyId !== companyId) return { ok: false, reason: 'الجهاز لم يعد موجودًا', rejection: r };
    const ctx: DeviceContext = { deviceId: device.id, branchId: r.branchId, companyId };
    const dto: SyncPushDto = r.kind === 'ORDER'
      ? ({ shifts: [], orders: [r.payload], cashMovements: [] } as unknown as SyncPushDto)
      : ({ shifts: [], orders: [], cashMovements: [r.payload] } as unknown as SyncPushDto);
    const cutoff = await this.cutoffOf(companyId, r.branchId);
    const touched: Touched = new Map();
    const res = r.kind === 'ORDER'
      ? await this.pushOrder(ctx, dto.orders[0], cutoff, touched)
      : await this.pushCashMovement(ctx, dto.cashMovements![0], touched);
    for (const t of touched.values()) await this.days.afterOrderChange(companyId, r.branchId, t.date, t.added);
    if (res.result === 'rejected') {
      const reason = 'reason' in res && res.reason ? res.reason : 'rejected';
      const updated = await this.prisma.syncRejection.update({ where: { id }, data: { reason, attempts: { increment: 1 }, lastAt: new Date() } });
      return { ok: false, reason, rejection: updated };
    }
    const updated = await this.prisma.syncRejection.update({ where: { id }, data: { resolvedAt: new Date(), resolution: 'ACCEPTED', resolvedBy: by } });
    return { ok: true, reason: null, rejection: updated };
  }

  /** هل يقع هذا الوقت داخل فترة مقفلة لهذا الفرع؟ */
  private async inClosedPeriod(branchId: string, at: Date) {
    const c = await this.prisma.periodClose.findFirst({
      where: { branchId, periodStart: { lte: at }, periodEnd: { gt: at } },
      select: { id: true },
    });
    return !!c;
  }

  private async pushOrder(
    device: DeviceContext,
    o: SyncOrderDto,
    cutoff: DayRule,
    touched: Touched,
    inline = true,
  ): Promise<OrderSyncResult> {
    const pays = toPayments(o, await this.tendersOf(device.companyId));
    if (typeof pays === 'string') return { id: o.id, result: 'rejected', reason: pays };
    const existing = await this.prisma.order.findUnique({
      where: { id: o.id },
      select: { id: true, deviceId: true, status: true, businessDate: true, deliveredAt: true },
    });

    if (existing) {
      if (existing.deviceId !== device.deviceId) {
        return { id: o.id, result: 'rejected', reason: 'id belongs to another device' };
      }
      // الطلب موجود: نسمح فقط بتحديث الحالة (مثلًا OPEN → PAID أو VOIDED)
      if (existing.status !== o.status) {
        const lateSync = await this.inClosedPeriod(device.branchId, new Date(existing.businessDate.getTime() + 9 * 3600_000));
        await this.prisma.$transaction([
          this.prisma.payment.deleteMany({ where: { orderId: o.id } }),
          this.prisma.order.update({
            where: { id: o.id },
            data: {
              status: o.status,
              paidAt: o.paidAt ? new Date(o.paidAt) : null,
              invoiceCounter: o.invoiceCounter,
              invoiceSeq: o.invoiceSeq,
              invoiceNumber: o.invoiceNumber,
              invoiceHash: o.invoiceHash,
              previousInvoiceHash: o.previousInvoiceHash,
              qrCode: o.qrCode,
              voidedById: o.voidedById,
              voidReason: o.voidReason,
              voidReasonCode: o.voidReasonCode,
              voidedAt: o.voidedAt ? new Date(o.voidedAt) : undefined,
              ...(lateSync ? { lateSync: true } : {}),
              payments: { create: pays },
              // م6: ما بعد المزامنة (إشعار دائن، إعادة المخزون، التنبيهات) في الطابور مع تغيير الحالة نفسه
              postedAt: null,
              ...(o.zatca?.length ? { zatcaDeviceDocs: o.zatca as unknown as Prisma.InputJsonValue } : {}),
            },
          }),
        ]);
        if (inline) await this.post.process(o.id);
        touch(touched, existing.businessDate, 0);
        return { id: o.id, result: 'accepted' };
      }
      // تسليم طلب الدرايف ثرو بعد دفعه: يُحدَّث وقت التسليم فقط
      if (o.deliveredAt && !existing.deliveredAt) {
        await this.prisma.order.update({ where: { id: o.id }, data: { deliveredAt: new Date(o.deliveredAt) } });
        return { id: o.id, result: 'accepted' };
      }
      // إعادة إرسال طلب وصل: قد يحمل مستندًا موقّعًا لم يُحفظ في المرة السابقة
      // (ح5: مستندات الطلب تُمسح بعد حفظها، فالمعيار وجود المستند نفسه لا المقارنة بالنسخة المؤقتة)
      if (o.zatca?.length) {
        const have = await this.prisma.zatcaDocument.findMany({ where: { orderId: o.id }, select: { type: true } });
        if (o.zatca.some((d) => !have.some((h) => h.type === d.type))) {
          await this.prisma.order.update({ where: { id: o.id }, data: { zatcaDeviceDocs: o.zatca as unknown as Prisma.InputJsonValue, postedAt: null } });
          if (inline) await this.post.process(o.id);
        }
      }
      return { id: o.id, result: 'duplicate' };
    }

    const problem = validateTotals(o);
    if (problem) return { id: o.id, result: 'rejected', reason: problem };
    if (o.status === 'REFUNDED') {
      const issue = await this.checkRefund(device, o);
      if (issue) return { id: o.id, result: 'rejected', reason: issue };
    }

    // يوم العمل = يوم الوردية (وردية الليل كلها ليوم واحد)، وإلا من وقت الطلب
    const shift = o.shiftId
      ? await this.prisma.shift.findFirst({ where: { id: o.shiftId, branchId: device.branchId }, select: { businessDate: true } })
      : null;
    // المراجعة: معرّفات الوردية والطاولة ومزوّد التوصيل يجب أن تكون من فرع الجهاز ومنشأته (لا يُنسب طلب لوردية فرع آخر)
    if (o.shiftId && !shift && (await this.prisma.shift.count({ where: { id: o.shiftId } }))) {
      return { id: o.id, result: 'rejected', reason: 'shift belongs to another branch' };
    }
    if (o.tableId && !(await this.prisma.diningTable.count({ where: { id: o.tableId, branchId: device.branchId } }))) {
      return { id: o.id, result: 'rejected', reason: 'table not in this branch' };
    }
    if (o.deliveryProviderId && !(await this.prisma.deliveryProvider.count({ where: { id: o.deliveryProviderId, companyId: device.companyId } }))) {
      return { id: o.id, result: 'rejected', reason: 'delivery provider not in this company' };
    }
    const businessDate = shift?.businessDate ?? businessDateOf(new Date(o.createdAt), cutoff.minutes, cutoff.tz);
    // الشهر يُقفل بأيام العمل: ظهر يوم العمل بتوقيت الرياض يقع داخل حدود شهره
    const lateSync = await this.inClosedPeriod(device.branchId, new Date(businessDate.getTime() + 9 * 3600_000));
    try {
      await this.prisma.order.create({
        data: {
          id: o.id,
          companyId: device.companyId,
          branchId: device.branchId,
          deviceId: device.deviceId,
          shiftId: o.shiftId,
          userId: o.userId,
          tableId: o.tableId,
          customerId: o.customerId,
          orderNumber: o.orderNumber,
          type: o.type,
          status: o.status,
          subtotal: o.subtotal,
          discount: o.discount,
          discountById: o.discountById,
          promotions: cleanPromotions(o.promotions),
          vatAmount: o.vatAmount,
          voidedById: o.voidedById,
          voidReason: o.voidReason,
              voidReasonCode: o.voidReasonCode,
          voidedAt: o.voidedAt ? new Date(o.voidedAt) : null,
          total: o.total,
          notes: o.notes,
          createdAt: new Date(o.createdAt),
          paidAt: o.paidAt ? new Date(o.paidAt) : null,
          invoiceCounter: o.invoiceCounter,
          invoiceSeq: o.invoiceSeq,
          invoiceNumber: o.invoiceNumber,
          invoiceHash: o.invoiceHash,
          previousInvoiceHash: o.previousInvoiceHash,
          qrCode: o.qrCode,
          refundOfId: o.refundOfId,
          restock: o.status === 'REFUNDED' && o.restock === true,
          deliveryProviderId: o.deliveryProviderId,
          lateSync,
          businessDate,
          carPlate: o.carPlate?.trim() || null,
          carColor: o.carColor?.trim() || null,
          customerPhone: o.customerPhone?.trim() || null,
          startedAt: o.startedAt ? new Date(o.startedAt) : null,
          deliveredAt: o.deliveredAt ? new Date(o.deliveredAt) : null,
          // م6: مستندات الهيئة الموقّعة على الجهاز تُحفظ مع الطلب نفسه (postedAt فارغ = في الطابور)
          zatcaDeviceDocs: o.zatca?.length ? (o.zatca as unknown as Prisma.InputJsonValue) : undefined,
          items: {
            create: o.items.map((i) => ({
              id: i.id,
              productId: i.productId,
              nameSnapshot: i.nameSnapshot,
              quantity: i.quantity,
              unitPrice: i.unitPrice,
              taxRateBp: i.taxRateBp,
              lineTotal: i.lineTotal,
              modifiers: i.modifiers ?? Prisma.JsonNull,
              notes: i.notes,
              measureMilli: i.measureMilli ?? null,
              measureUnit: i.measureUnit ?? null,
              measureUnitPrice: i.measureUnitPrice ?? null,
              scanCode: i.scanCode ?? null,
            })),
          },
          payments: { create: pays },
        },
      });
      // الفاتورة الإلكترونية، ثم خصم مكونات الوصفات، ثم تنبيهات السلامة (م4) — بطابور مضمون (م6)
      if (inline) await this.post.process(o.id);
      touch(touched, businessDate, 1);
      return { id: o.id, result: 'accepted' };
    } catch (e) {
      // جهازان أو طلبان متزامنان بنفس المعرّف: الأول فاز، والثاني تكرار
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        return { id: o.id, result: 'duplicate' };
      }
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') {
        return { id: o.id, result: 'rejected', reason: `unknown reference: ${e.meta?.field_name ?? ''}` };
      }
      throw e;
    }
  }
}

type TenderRef = { id: string; code: string; kind: PaymentMethod };
type Touched = Map<string, { date: Date; added: number }>;
const touch = (t: Touched, date: Date, added: number) => {
  const k = date.toISOString().slice(0, 10);
  const e = t.get(k) ?? { date, added: 0 };
  e.added += added;
  t.set(k, e);
};

/**
 * دفعات الطلب بطرقها: الطريقة المرسلة يجب أن تكون من طرق المنشأة، وتصنيفها منها لا من الجهاز.
 * الكاشير القديم يرسل التصنيف فقط فيُربط بالطريقة المقابلة (نقدًا، فيزا/ماستركارد، أونلاين).
 */
function toPayments(o: SyncOrderDto, tenders: TenderRef[]) {
  const fallback: Record<string, string> = { CASH: 'CASH', CARD: 'CARD', ONLINE: 'ONLINE' };
  const out = [];
  for (const p of o.payments) {
    const t = p.tenderId ? tenders.find((x) => x.id === p.tenderId) : tenders.find((x) => x.code === fallback[p.method]);
    if (p.tenderId && !t) return `unknown payment method ${p.tenderId}`;
    const method = t?.kind ?? p.method;
    if (p.tendered != null && (method !== 'CASH' || p.tendered < p.amount)) return 'tendered cash must cover the cash amount';
    out.push({
      id: p.id, method, tenderId: t?.id ?? null, amount: p.amount,
      tendered: method === 'CASH' ? p.tendered ?? null : null,
      reference: p.reference?.trim() || null, createdAt: new Date(p.createdAt),
    });
  }
  return out;
}

/** يُنظّف لقطة العروض القادمة من الجهاز قبل حفظها */
function cleanPromotions(list?: { id: string; name: string; amount: number }[]): Prisma.InputJsonValue | typeof Prisma.DbNull {
  // بلا عروض: قيمة فارغة في القاعدة (لا JSON null) حتى لا تتعطل استعلامات المصفوفة
  if (!Array.isArray(list) || !list.length) return Prisma.DbNull;
  const out = list
    .filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string' && Number.isInteger(x.amount) && x.amount > 0)
    .slice(0, 10)
    .map((x) => ({ id: x.id.slice(0, 40), name: x.name.slice(0, 60), amount: x.amount }));
  return out.length ? out : Prisma.DbNull;
}

/** فحص سلامة الأرقام القادمة من الجهاز قبل حفظها */
export function validateTotals(o: SyncOrderDto): string | null {
  // سطر القياس (التجزئة): سعره = الوزن × سعر الوحدة بالتقريب نفسه في الكاشير. السطر العادي لا يتأثر
  for (const i of o.items) {
    const bad = measuredLineError(i);
    if (bad) return bad;
  }
  const itemsSum = o.items.reduce((s, i) => s + i.lineTotal, 0);
  if (itemsSum - o.discount !== o.subtotal) {
    return `subtotal mismatch: items ${itemsSum} - discount ${o.discount} != ${o.subtotal}`;
  }
  if (o.subtotal + o.vatAmount !== o.total) {
    return `total mismatch: ${o.subtotal} + ${o.vatAmount} != ${o.total}`;
  }
  if (o.status === 'PAID' || o.status === 'REFUNDED') {
    const paid = o.payments.reduce((s, p) => s + p.amount, 0);
    if (paid < o.total) return `${o.status === 'PAID' ? 'underpaid' : 'refund payment mismatch'}: ${paid} < ${o.total}`;
    // الدفع المختلط: المبالغ تساوي الإجمالي بالضبط، والزيادة النقدية تُسجَّل في tendered (الباقي)
    if (o.payments.length > 1 && paid !== o.total) return `split payments ${paid} != total ${o.total}`;
  }
  return null;
}
