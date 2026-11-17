import { Type } from 'class-transformer';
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
  IsString,
  IsUUID,
  Min,
  ValidateNested,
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
