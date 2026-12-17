import { plainToInstance, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  Matches,
  IsOptional,
  MaxLength,
  IsNumberString,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
  ValidationError,
  validateSync,
} from 'class-validator';
import { CashMoveType, OrderStatus, OrderType, PaymentMethod } from '@prisma/client';
import { ALL_CASH_REASONS } from '../org/cash';

export class SyncOrderItemDto {
  @IsUUID() id: string;
  @IsUUID() productId: string;
  @IsString() nameSnapshot: string;
  @IsInt() @Min(1) quantity: number;
  @IsInt() @Min(0) unitPrice: number;
  @IsInt() @Min(0) taxRateBp: number;
  @IsInt() @Min(0) lineTotal: number;
  @IsOptional() @IsArray() modifiers?: { id: string; name: string; price: number }[];
  @IsOptional() @IsString() notes?: string;
  // سطر القياس (التجزئة): تُفحص معًا في measuredLineError
  @IsOptional() @IsInt() measureMilli?: number | null;
  @IsOptional() @IsString() @MaxLength(4) measureUnit?: string | null;
  @IsOptional() @IsInt() @Min(0) measureUnitPrice?: number | null;
  @IsOptional() @IsString() @MaxLength(32) scanCode?: string | null;
}

export class SyncPaymentDto {
  @IsUUID() id: string;
  @IsEnum(PaymentMethod) method: PaymentMethod;
  @IsOptional() @IsUUID() tenderId?: string; // طريقة الدفع بكودها (مدى، فيزا…)
  @IsInt() @Min(0) amount: number;
  @IsOptional() @IsInt() @Min(0) tendered?: number; // النقد المستلم (قبل الباقي)
  @IsOptional() @IsString() reference?: string;
  @IsDateString() createdAt: string;
}

/** مستند هيئة وقّعه الجهاز لحظة البيع (ح1-4) */
export class SyncZatcaDocDto {
  @IsIn(['INVOICE', 'CREDIT_NOTE']) type: string;
  /** بيانات المستند كما بناها الجهاز (يُتحقق منها في device-documents.ts) */
  @IsObject() ubl: Record<string, unknown>;
  @Matches(/^[A-Za-z0-9+/]{43}=$/) hash: string;
  @IsString() @MaxLength(200) signature: string;
  @IsDateString() signingTime: string;
  @IsOptional() @IsString() @MaxLength(2000) qr?: string;
}

/** توقيع الجهاز لمستند صدر عند الخادم قبل ربطه بمفتاحه */
export class SyncZatcaSignatureDto {
  @IsUUID() id: string;
  @IsString() @MaxLength(200) signature: string;
  @IsDateString() signingTime: string;
}

export class SyncOrderDto {
  @IsUUID() id: string;
  @IsOptional() @IsUUID() shiftId?: string;
  @IsUUID() userId: string;
  @IsOptional() @IsUUID() tableId?: string;
  @IsOptional() @IsUUID() customerId?: string;
  @IsInt() orderNumber: number;
  @IsEnum(OrderType) type: OrderType;
  @IsEnum(OrderStatus) status: OrderStatus;
  @IsInt() @Min(0) subtotal: number;
  @IsInt() @Min(0) discount: number;
  @IsInt() @Min(0) vatAmount: number;
  @IsInt() @Min(0) total: number;
  @IsOptional() @IsString() notes?: string;
  @IsDateString() createdAt: string;
  @IsOptional() @IsDateString() paidAt?: string;
  @IsOptional() @IsInt() invoiceCounter?: number;
  @IsOptional() @IsInt() @Min(1) invoiceSeq?: number;
  @IsOptional() @IsString() @MaxLength(40) invoiceNumber?: string;
  @IsOptional() @IsString() invoiceHash?: string;
  @IsOptional() @IsString() previousInvoiceHash?: string;
  @IsOptional() @IsString() qrCode?: string;
  @IsOptional() @IsUUID() refundOfId?: string;
  /** للمرتجع: إعادة المكونات للمخزون */
  @IsOptional() @IsBoolean() restock?: boolean;
  @IsOptional() @IsUUID() deliveryProviderId?: string;
  @IsOptional() @IsUUID() discountById?: string;
  /** العروض المطبّقة تلقائيًا: [{ id, name, amount }] */
  @IsOptional() @IsArray() @ArrayMaxSize(10) promotions?: { id: string; name: string; amount: number }[];
  @IsOptional() @IsUUID() voidedById?: string;
  @IsOptional() @IsString() voidReason?: string;
  @IsOptional() @IsString() @MaxLength(30) voidReasonCode?: string;
  @IsOptional() @IsDateString() voidedAt?: string;
  // الدرايف ثرو ووقت الخدمة
  @IsOptional() @IsString() @MaxLength(20) carPlate?: string;
  @IsOptional() @IsString() @MaxLength(30) carColor?: string;
  @IsOptional() @IsString() @MaxLength(20) customerPhone?: string;
  @IsOptional() @IsDateString() startedAt?: string;
  @IsOptional() @IsDateString() deliveredAt?: string;

  @IsArray() @ValidateNested({ each: true }) @Type(() => SyncOrderItemDto)
  items: SyncOrderItemDto[];

  @IsArray() @ValidateNested({ each: true }) @Type(() => SyncPaymentDto)
  payments: SyncPaymentDto[];

  /** الفاتورة والإشعار الدائن موقّعين على الجهاز (إن كان مربوطًا بمفتاحه) */
  @IsOptional() @IsArray() @ArrayMaxSize(2) @ValidateNested({ each: true }) @Type(() => SyncZatcaDocDto)
  zatca?: SyncZatcaDocDto[];
}

export class SyncPettyLineDto {
  @IsUUID() itemId: string;
  /** بالوحدة الأساسية */
  @IsNumberString() quantity: string;
  @IsInt() @Min(1) total: number;
}

/** أصناف المشتريات النقدية (PETTY_PURCHASE): ما اشتُري من الدرج وبكم */
export class SyncPettyPurchaseDto {
  @IsOptional() @IsString() @MaxLength(80) vendorName?: string;
  @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => SyncPettyLineDto) lines: SyncPettyLineDto[];
}

/** إدخال أو إخراج نقد من درج الوردية */
export class SyncCashMovementDto {
  @IsUUID() id: string;
  @IsUUID() shiftId: string;
  @IsUUID() userId: string;
  @IsOptional() @IsUUID() approvedById?: string;
  @IsEnum(CashMoveType) type: CashMoveType;
  @IsIn(ALL_CASH_REASONS) reason: string;
  @IsInt() @Min(1) amount: number;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  @IsOptional() @IsString() @MaxLength(60) reference?: string;
  @IsDateString() createdAt: string;
  @IsOptional() @ValidateNested() @Type(() => SyncPettyPurchaseDto) purchase?: SyncPettyPurchaseDto;
}

export class SyncShiftDto {
  @IsUUID() id: string;
  @IsUUID() userId: string;
  @IsDateString() openedAt: string;
  @IsOptional() @IsDateString() closedAt?: string;
  @IsInt() @Min(0) openingCash: number;
  @IsOptional() @IsInt() closingCash?: number;
  @IsOptional() @IsInt() expectedCash?: number;
  /** آخر وردية في اليوم: إغلاقها يُقفل يوم العمل */
  @IsOptional() @IsBoolean() endsDay?: boolean;
}

/** دفعة مزامنة واحدة من الجهاز: الورديات أولًا ثم الطلبات */
export class SyncPushDto {
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => SyncShiftDto)
  shifts: SyncShiftDto[];

  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => SyncOrderDto)
  orders: SyncOrderDto[];

  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => SyncCashMovementDto)
  cashMovements?: SyncCashMovementDto[];

  /** حالة الجهاز: كل الطلبات غير المرسلة (بما فيها هذه الدفعة) */
  @IsOptional() @IsInt() @Min(0) pendingTotal?: number;
  /** أقدم طلب معلّق خارج هذه الدفعة (إن وُجد) */
  @IsOptional() @IsDateString() oldestOutsideBatch?: string;

  /** تواقيع الجهاز لمستندات صدرت عند الخادم قبل ربطه بمفتاحه */
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => SyncZatcaSignatureDto)
  zatcaSignatures?: SyncZatcaSignatureDto[];
}

/**
 * غلاف الدفعة كما تصل من الجهاز: العناصر تُتحقق واحدًا واحدًا (splitPush) لا الدفعة كلها.
 * كان عنصر واحد مخالف (ملاحظة نقد أطول من الحد، أو أكثر من 10 عروض) يرفض الدفعة كلها بخطأ 400،
 * فيعيدها الجهاز كل 15 ثانية ويتوقف عن المزامنة نهائيًا وهو يظهر «بدون إنترنت».
 */
export class SyncPushEnvelope {
  @IsArray() @ArrayMaxSize(500) shifts: unknown[];
  @IsArray() @ArrayMaxSize(200) orders: unknown[];
  @IsOptional() @IsArray() @ArrayMaxSize(500) cashMovements?: unknown[];
  @IsOptional() @IsInt() @Min(0) pendingTotal?: number;
  @IsOptional() @IsDateString() oldestOutsideBatch?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(200) zatcaSignatures?: unknown[];
}

export interface InvalidItem { id: string; raw: unknown; reason: string }

function check<T extends object>(cls: new () => T, list: unknown[] | undefined) {
  const ok: T[] = [];
  const bad: InvalidItem[] = [];
  for (const raw of list ?? []) {
    const item = plainToInstance(cls, raw);
    const errors = validateSync(item as object, { whitelist: true, forbidUnknownValues: false });
    if (!errors.length) ok.push(item);
    else {
      const id = raw && typeof raw === 'object' && typeof (raw as { id?: unknown }).id === 'string' ? (raw as { id: string }).id : '';
      bad.push({ id, raw, reason: `invalid: ${flatten(errors).slice(0, 3).join('; ')}` });
    }
  }
  return { ok, bad };
}

function flatten(errors: ValidationError[], path = ''): string[] {
  return errors.flatMap((e) => {
    const p = path ? `${path}.${e.property}` : e.property;
    return [...Object.values(e.constraints ?? {}).map((c) => `${p}: ${c}`), ...flatten(e.children ?? [], p)];
  });
}

/** يفصل العناصر السليمة عن المخالفة: السليمة تُعالج، والمخالف يُرفض وحده ويُحفظ للإدارة */
export function splitPush(body: SyncPushEnvelope) {
  const shifts = check(SyncShiftDto, body.shifts);
  const orders = check(SyncOrderDto, body.orders);
  const cash = check(SyncCashMovementDto, body.cashMovements);
  const sigs = check(SyncZatcaSignatureDto, body.zatcaSignatures);
  const dto = Object.assign(new SyncPushDto(), {
    shifts: shifts.ok, orders: orders.ok, cashMovements: cash.ok, zatcaSignatures: sigs.ok,
    pendingTotal: body.pendingTotal, oldestOutsideBatch: body.oldestOutsideBatch,
  });
  return { dto, invalid: { shifts: shifts.bad, orders: orders.bad, cashMovements: cash.bad } };
}
