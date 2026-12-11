import { DATA_SCOPES, DataScope, forgetScope } from '../auth/scope';
import { cancelTransfer, resetOwnership, transferBranch } from '../org/ownership';
import { checkCode, keepCode, nextCode } from '../org/codes';
import { guardLastAdmin } from '../org/admin-guard';
import { checkInvoiceFormat, DEFAULT_INVOICE_FORMAT, nextDeviceNumber } from '../org/invoice-number';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { deleteUpload, saveUpload } from '../storage/files';
import { DeviceType, Prisma } from '@prisma/client';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { hashPassword } from '../auth/crypto';
import { assertPinFree, assertPinStrength, pinData, refreshPinKeys } from '../auth/pin';
import { PERMISSION_GROUPS, PERMISSIONS, normalizePermissions } from '../auth/permissions';
import { hashToken } from '../auth/device-auth.guard';
import { forgetUser } from '../auth/access';
import { forgetCutoffs } from '../org/cutoff';
import { CLEAR_UNLINK, codeActive, hashUnlinkCode, unlinkActive, UNLINK_MAX_ATTEMPTS, UNLINK_SEEN_MS } from '../org/device-unlink';
import { TFA_OFF } from '../auth/two-factor';
import { COUNTRIES, countryOf, validTimezone } from '../org/countries';

export { PERMISSIONS } from '../auth/permissions';

/** تكرار كود فريد (فرع، منطقة، شركة امتياز) → رسالة واضحة */
export function dupCode(e: unknown): never {
  if ((e as { code?: string }).code === 'P2002') throw new BadRequestException('الكود مستخدم من قبل — اختر كودًا آخر');
  throw e;
}

class CompanyDto {
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() nameEn?: string;
  @IsOptional() @Matches(/^3\d{13}3$/, { message: 'الرقم الضريبي 15 رقمًا يبدأ وينتهي بـ 3' }) vatNumber?: string;
  @IsOptional() @IsString() crNumber?: string;
  // بداية يوم العمل بالدقائق بعد منتصف الليل (0 حتى 12:00 ظهرًا)
  @IsOptional() @IsInt() @Min(0) @Max(720) dayCutoffMinutes?: number;
  // أنواع الطلب المفعّلة في الكاشير بالترتيب (الأول افتراضي)
  @IsOptional() @IsArray() @ArrayMinSize(1) @IsIn(['DRIVE_THRU', 'TAKEAWAY', 'DINE_IN', 'DELIVERY'], { each: true }) orderTypes?: string[];
  // صيغة رقم الفاتورة، مثل {BRANCH}-{DEVICE}-{SEQ}
  @IsOptional() @IsString() invoiceNumberFormat?: string;
  // العدّ الأعمى عند إغلاق الوردية
  @IsOptional() @IsBoolean() blindCashCount?: boolean;
  // قناة البيع تبقى على آخر اختيار بعد كل طلب (بدلًا من الرجوع للافتراضية)
  @IsOptional() @IsBoolean() keepOrderType?: boolean;
  // رقم السيارة إلزامي في الدرايف ثرو
  @IsOptional() @IsBoolean() driveThruPlateRequired?: boolean;
  // برنامج الولاء
  @IsOptional() @IsBoolean() loyaltyEnabled?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(100) loyaltyEarnPerSar?: number;
  // التحقق الثنائي لمستخدمي اللوحة: OFF | ADMINS | ALL
  @IsOptional() @IsIn(['OFF', 'ADMINS', 'ALL']) twoFactorPolicy?: 'OFF' | 'ADMINS' | 'ALL';
}

/** كلمة مرور مؤقتة مقروءة: 10 أحرف وأرقام بلا المتشابه (0/O، 1/l/I) */
function tempPassword() {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(10);
  return Array.from(bytes, (b) => abc[b % abc.length]).join('');
}

/** كلمة المرور المطلوبة من النموذج: مؤقتة يولّدها النظام، أو يكتبها المدير؛ null = بلا تغيير */
function passwordOf(dto: UserDto): { password: string; mustChange: boolean; temp: boolean } | null {
  if (dto.passwordMode === 'TEMP') {
    if (!dto.email) throw new BadRequestException('كلمة المرور المؤقتة تحتاج بريدًا إلكترونيًا للدخول');
    return { password: tempPassword(), mustChange: true, temp: true };
  }
  if (!dto.password) return null;
  if (!dto.email) throw new BadRequestException('كلمة المرور تحتاج بريدًا إلكترونيًا للدخول');
  return { password: dto.password, mustChange: dto.mustChangePassword ?? true, temp: false };
}

class BranchDto {
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() nameEn?: string;
  @IsOptional() @IsString() address?: string;
  @IsOptional() @IsString() city?: string;
  @IsOptional() @IsString() district?: string;
  @IsOptional() @IsString() street?: string;
  @IsOptional() @Matches(/^\d{4}$/, { message: 'رقم المبنى 4 أرقام' }) buildingNumber?: string;
  @IsOptional() @Matches(/^\d{5}$/, { message: 'الرمز البريدي 5 أرقام' }) postalCode?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  // الهيكل التنظيمي
  @IsOptional() @Matches(/^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/, { message: 'كود الفرع حروف إنجليزية وأرقام وشرطة، حتى 20 خانة' }) code?: string;
  @IsOptional() @IsUUID() regionId?: string | null;
  @IsOptional() @IsIn(['OWNED', 'FRANCHISE']) ownership?: string;
  @IsOptional() @IsUUID() franchiseeId?: string | null;
  @IsOptional() @IsString() costCenter?: string;
  @IsOptional() @IsString() warehouseCode?: string;
  @IsOptional() @IsString() cashAccount?: string;
  @IsOptional() @IsString() paymentProvider?: string;
  // التوريد
  @IsOptional() @IsIn(['STORE', 'WAREHOUSE', 'FACTORY']) locationType?: string;
  @IsOptional() @IsString() supplySourceId?: string | null;
  @IsOptional() @IsIn(['DELIVERY', 'PICKUP']) deliveryMode?: string;
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED', 'CLOSED']) status?: string;
  // بداية يوم العمل لهذا الفرع (دقائق بعد منتصف الليل)، null = إعداد المنشأة
  @IsOptional() @IsInt() @Min(0) @Max(720) dayCutoffMinutes?: number | null;
  // الدولة: تختار العملة والمنطقة الزمنية الافتراضيتين، ويمكن تغيير المنطقة (دول بأكثر من منطقة)
  @IsOptional() @IsIn(COUNTRIES.map((c) => c.code)) countryCode?: string;
  @IsOptional() @IsString() timezone?: string;
  /** نسبة الضريبة بنقاط الأساس (500 = 5%)، إلزامية خارج السعودية؛ null = نسبة الصنف */
  @IsOptional() @IsInt() @Min(0) @Max(5000) taxRateBp?: number | null;
}

class UnlinkConfirmDto {
  @Matches(/^\d{6}$/, { message: 'الرمز 6 أرقام' }) code: string;
}

class DeviceDto {
  @IsUUID() branchId: string;
  @IsEnum(DeviceType) type: DeviceType;
  @IsString() @MinLength(1) name: string;
}

class TableDto {
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() area?: string;
  @IsOptional() @IsInt() @Min(1) seats?: number;
}

class RoleDto {
  @IsString() @MinLength(1) name: string;
  @IsArray() @IsString({ each: true }) permissions: string[];
}

class UserDto {
  @IsString() @MinLength(1) name: string;
  @IsUUID() roleId: string;
  @IsOptional() @IsEmail() email?: string;
  /** جوال الموظف (للرسائل) */
  @IsOptional() @IsString() @MaxLength(20) phone?: string;
  @IsOptional() @IsString() @MinLength(8, { message: 'كلمة المرور 8 أحرف على الأقل' }) password?: string; // للوحة التحكم
  /** TEMP = كلمة مؤقتة يولّدها النظام وتظهر مرة واحدة؛ SET = يكتبها المدير (password) */
  @IsOptional() @IsIn(['TEMP', 'SET']) passwordMode?: 'TEMP' | 'SET';
  /** كلمة المرور التي كتبها المدير: يغيّرها الموظف عند أول دخول (افتراضيًا نعم) */
  @IsOptional() @IsBoolean() mustChangePassword?: boolean;
  /** فقد الموظف جواله: يُلغى التحقق الثنائي ويُعيد إعداده عند الدخول التالي */
  @IsOptional() @IsBoolean() resetTwoFactor?: boolean;
  @IsOptional() @Matches(/^\d{4,6}$/, { message: 'PIN من 4 إلى 6 أرقام' }) pin?: string;
  @IsArray() @IsUUID('all', { each: true }) branchIds: string[];
  @IsOptional() @IsBoolean() isActive?: boolean;
  // نطاق البيانات في لوحة التحكم
  @IsOptional() @IsIn(DATA_SCOPES) dataScope?: DataScope;
  @IsOptional() @IsUUID() scopeRegionId?: string | null;
  @IsOptional() @IsUUID() scopeFranchiseeId?: string | null;
  /** كود الموظف/البائع EMP-0001: تلقائي، أو يدوي عند التأسيس، ثم ثابت */
  @IsOptional() @IsString() code?: string;
}

/** حقول نطاق البيانات بعد التحقق */
function scopeData(dto: UserDto) {
  const s = dto.dataScope ?? 'ALL';
  return {
    dataScope: s,
    scopeRegionId: s === 'REGION' ? dto.scopeRegionId ?? null : null,
    scopeFranchiseeId: s === 'FRANCHISEE' ? dto.scopeFranchiseeId ?? null : null,
  };
}

class TransferDto {
  @IsIn(['OWNED', 'FRANCHISE']) ownership: 'OWNED' | 'FRANCHISE';
  @IsOptional() @IsUUID() franchiseeId?: string | null;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) effectiveDate: string;
  @IsString() @MinLength(2) @MaxLength(60) approvalRef: string;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}

class MinVersionDto {
  @IsOptional() @IsInt() @Min(1) @Max(1_000_000_000) minBuild?: number | null;
}

@Controller('admin')
@UseGuards(AdminAuthGuard)
@RequirePermission('org.settings')
export class OrgAdminController {
  constructor(private readonly prisma: PrismaService) {}

  // ───────────── المنشأة ─────────────

  @Get('company')
  company(@CurrentAdmin() a: AdminContext) {
    return this.prisma.company.findUnique({ where: { id: a.companyId } });
  }

  /** حالة خطوات دليل البدء بعدّادات خفيفة (بدل جلب المنيو والموظفين كاملين في كل فتحة للوحة) */
  @Get('setup-status')
  async setupStatus(@CurrentAdmin() a: AdminContext) {
    const [company, branches, products, cashiers, devices] = await Promise.all([
      this.prisma.company.findUnique({ where: { id: a.companyId }, select: { vatNumber: true, crNumber: true } }),
      this.prisma.branch.findMany({ where: { companyId: a.companyId }, select: { city: true, district: true, street: true, buildingNumber: true, postalCode: true } }),
      this.prisma.product.count({ where: { companyId: a.companyId } }),
      this.prisma.user.count({
        where: { companyId: a.companyId, isSystem: false, isActive: true, OR: [{ pinHash: { not: null } }, { pinSealed: { not: null } }] },
      }),
      this.prisma.device.count({ where: { branch: { companyId: a.companyId }, lastSeenAt: { not: null } } }),
    ]);
    return {
      company: !!company?.vatNumber && !!company?.crNumber,
      branch: branches.some((b) => b.city && b.district && b.street && b.buildingNumber && b.postalCode),
      menu: products > 0,
      staff: cashiers > 0,
      device: devices > 0,
    };
  }

  @Put('company')
  updateCompany(@CurrentAdmin() a: AdminContext, @Body() dto: CompanyDto) {
    forgetCutoffs(a.companyId);
    return this.prisma.company.update({
      where: { id: a.companyId },
      data: {
        ...dto,
        ...(dto.orderTypes ? { orderTypes: [...new Set(dto.orderTypes)] } : {}),
        ...(dto.invoiceNumberFormat !== undefined ? { invoiceNumberFormat: checkInvoiceFormat(dto.invoiceNumberFormat || DEFAULT_INVOICE_FORMAT) } : {}),
      },
    });
  }

  /** شعار المنشأة: PNG أو JPG حتى 1 ميجابايت (يفضّل مربعًا بخلفية شفافة) */
  @Post('company/logo')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 1024 * 1024 } }))
  async uploadLogo(
    @CurrentAdmin() a: AdminContext,
    @UploadedFile() file: { buffer: Buffer; mimetype: string } | undefined,
  ) {
    if (!file) throw new BadRequestException('لم يُرسل ملف');
    const ext = ({ 'image/png': 'png', 'image/jpeg': 'jpg' } as Record<string, string>)[file.mimetype];
    if (!ext) throw new BadRequestException('الصيغ المسموحة: PNG, JPG');
    const url = `/uploads/company/${a.companyId}-${randomBytes(4).toString('hex')}.${ext}`;
    await saveUpload(this.prisma, url, file.mimetype, file.buffer);
    const old = await this.prisma.company.findUnique({ where: { id: a.companyId }, select: { logoUrl: true } });
    await deleteUpload(this.prisma, old?.logoUrl);
    return this.prisma.company.update({ where: { id: a.companyId }, data: { logoUrl: url } });
  }

  @Delete('company/logo')
  async deleteLogo(@CurrentAdmin() a: AdminContext) {
    const c = await this.prisma.company.findUnique({ where: { id: a.companyId }, select: { logoUrl: true } });
    await deleteUpload(this.prisma, c?.logoUrl);
    return this.prisma.company.update({ where: { id: a.companyId }, data: { logoUrl: null } });
  }

  // ───────────── الفروع ─────────────

  @RequirePermission() // أسماء الفروع تحتاجها كل الصفحات
  @Get('branches')
  async branches(@CurrentAdmin() a: AdminContext) {
    // الاستعلامان مستقلان: معًا بدل الواحد بعد الآخر (كل واحد يكلّف رحلة للقاعدة)
    const [list, soldRows] = await Promise.all([
      this.prisma.branch.findMany({
        where: { companyId: a.companyId, ...(a.branchIds ? { id: { in: a.branchIds } } : {}) },
        orderBy: { createdAt: 'asc' },
        include: {
          devices: {
            select: { id: true, name: true, type: true, lastSeenAt: true, createdAt: true, apiTokenHash: true, appVersion: true, appBuild: true, unlinkRequestedAt: true, unlinkedAt: true },
            orderBy: { createdAt: 'asc' },
          },
          tables: { orderBy: { name: 'asc' } },
          region: { select: { id: true, code: true, name: true } },
          franchisee: { select: { id: true, code: true, name: true } },
        },
      }),
      // الفروع التي باعت: لا تتغير دولتها ولا منطقتها (EXISTS على فهرس الفرع، بلا عدّ الطلبات)
      this.prisma.$queryRaw<{ id: string }[]>`
        SELECT b.id::text AS id FROM "Branch" b
        WHERE b."companyId" = ${a.companyId}::uuid AND EXISTS (SELECT 1 FROM "Order" o WHERE o."branchId" = b.id)`,
    ]);
    const sold = new Set(soldRows.map((r) => r.id));
    return list.map((b) => ({
      ...b,
      hasOrders: sold.has(b.id),
      devices: b.devices.map(({ apiTokenHash, unlinkRequestedAt, ...d }) => ({ ...d, active: !!apiTokenHash, unlinkRequested: !!apiTokenHash && unlinkActive(unlinkRequestedAt) })),
    }));
  }

  @RequirePermission('org.branches')
  @Post('branches')
  async createBranch(@CurrentAdmin() a: AdminContext, @Body() dto: BranchDto) {
    const c = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { maxBranches: true } });
    if (c.maxBranches != null && (await this.prisma.branch.count({ where: { companyId: a.companyId, isActive: true } })) >= c.maxBranches) {
      throw new BadRequestException(`وصلت للحد الأقصى من الفروع في باقتك (${c.maxBranches}) — تواصل مع مزوّد النظام للترقية`);
    }
    const data = await this.branchData(a, dto, null);
    return this.prisma.$transaction(async (tx) => {
      forgetCutoffs(a.companyId);
      const b = await tx.branch.create({ data: { ...data, name: dto.name, companyId: a.companyId } });
      await resetOwnership(tx, a.companyId, b.id, b.ownership, b.franchiseeId);
      return b;
    }).catch(dupCode);
  }

  @RequirePermission('org.branches')
  @Put('branches/:id')
  async updateBranch(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: BranchDto) {
    const existing = await this.ownBranch(a, id);
    const data = await this.branchData(a, dto, existing);
    const ownerChanged = data.ownership !== existing.ownership || (data.franchiseeId ?? null) !== (existing.franchiseeId ?? null);
    if (ownerChanged) {
      // بعد أول بيع: تغيير المالك نقلٌ بتاريخ (حتى لا تُنسب مبيعات سابقة للمالك الجديد)
      const sold = await this.prisma.order.count({ where: { branchId: id } });
      const history = await this.prisma.branchOwnership.count({ where: { branchId: id } });
      if (sold || history > 1) throw new BadRequestException('للفرع مبيعات: غيّر المالك من «نقل ملكية الفرع» بتاريخ النقل وموافقة الشركة');
    }
    return this.prisma.$transaction(async (tx) => {
      forgetCutoffs(a.companyId);
      const b = await tx.branch.update({ where: { id }, data });
      if (ownerChanged) await resetOwnership(tx, a.companyId, id, b.ownership, b.franchiseeId);
      return b;
    }).catch(dupCode);
  }

  /** سجل ملكية الفرع (الحالي والسابق والمجدول) */
  @RequirePermission('org.branches')
  @Get('branches/:id/ownership')
  async ownershipHistory(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.ownBranch(a, id);
    const [list, devices] = await Promise.all([
      this.prisma.branchOwnership.findMany({
        where: { branchId: id }, orderBy: { fromDate: 'desc' },
        include: { franchisee: { select: { id: true, code: true, name: true, vatNumber: true } } },
      }),
      this.prisma.device.count({ where: { branchId: id, zatcaStatus: { not: 'NONE' } } }),
    ]);
    const users = await this.prisma.user.findMany({ where: { id: { in: list.map((x) => x.createdById).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
    return {
      zatcaDevices: devices,
      history: list.map((x) => ({
        id: x.id, ownership: x.ownership, franchisee: x.franchisee,
        from: x.fromDate.toISOString().slice(0, 10) === '2000-01-01' ? null : x.fromDate.toISOString().slice(0, 10),
        to: x.toDate?.toISOString().slice(0, 10) ?? null,
        approvalRef: x.approvalRef, notes: x.notes, createdAt: x.createdAt,
        createdBy: users.find((u) => u.id === x.createdById)?.name ?? null,
      })),
    };
  }

  /** نقل ملكية الفرع (بيع لشركة امتياز أخرى، أو استرداده للمنشأة) من تاريخ يوم عمل */
  @RequirePermission('org.branches')
  @Post('branches/:id/transfer')
  async transfer(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TransferDto) {
    if (a.branchIds) throw new ForbiddenException('نقل ملكية الفروع من صلاحيات الإدارة المركزية');
    await this.ownBranch(a, id);
    return transferBranch(this.prisma, a.companyId, id, dto, a.userId);
  }

  @RequirePermission('org.branches')
  @Delete('branches/:id/transfer/:tid')
  async cancelTransfer(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Param('tid', ParseUUIDPipe) tid: string) {
    if (a.branchIds) throw new ForbiddenException('نقل ملكية الفروع من صلاحيات الإدارة المركزية');
    await this.ownBranch(a, id);
    return cancelTransfer(this.prisma, a.companyId, id, tid);
  }

  /** يتحقق من حقول الهيكل التنظيمي ويحوّل الحالة إلى isActive (المغلق فقط غير نشط) */
  private async branchData(
    a: AdminContext,
    dto: BranchDto,
    existing: { id: string; code: string | null; ownership: string; franchiseeId: string | null; status: string; countryCode: string; timezone: string; taxRateBp: number | null } | null,
  ) {
    const { status: st, isActive, code, regionId, franchiseeId, ownership, countryCode, timezone, taxRateBp, supplySourceId, ...rest } = dto;
    const empty = (v?: string | null) => (v === undefined ? undefined : v?.trim() || null);
    // كود الفرع ثابت: يُعيَّن مرة ولا يتغير (تحمله القيود والتقارير)
    const newCode = empty(code)?.toUpperCase();
    if (existing?.code && newCode !== undefined && newCode !== existing.code) {
      throw new BadRequestException(`كود الفرع ${existing.code} ثابت ولا يتغير`);
    }
    const own = ownership ?? existing?.ownership ?? 'OWNED';
    const fr = franchiseeId === undefined ? existing?.franchiseeId ?? null : franchiseeId;
    if (own === 'FRANCHISE' && !fr) throw new BadRequestException('اختر شركة الامتياز لفرع الامتياز');
    if (regionId) {
      if (!(await this.prisma.region.count({ where: { id: regionId, companyId: a.companyId } }))) throw new BadRequestException('منطقة غير صحيحة');
    }
    if (own === 'FRANCHISE' && fr) {
      if (!(await this.prisma.franchisee.count({ where: { id: fr, companyId: a.companyId } }))) throw new BadRequestException('شركة امتياز غير صحيحة');
    }
    const status = st ?? (isActive === undefined ? undefined : isActive ? (existing?.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE') : 'CLOSED');
    const country = await this.countryData(dto, existing, { countryCode, timezone, taxRateBp });
    // المستودع الذي يورّد للفرع: مستودع أو مصنع من المنشأة نفسها
    if (supplySourceId) {
      const src = await this.prisma.branch.findFirst({ where: { id: supplySourceId, companyId: a.companyId }, select: { id: true, ownership: true } });
      // المصدر مستودع أو مصنع، أو فرع مملوك بمطبخ مركزي يحضّر لغيره؛ فرع الامتياز لا يورّد
      if (!src || src.id === existing?.id || src.ownership === 'FRANCHISE') throw new BadRequestException('اختر مستودعًا أو فرعًا مملوكًا يورّد لهذا الفرع');
    }
    return {
      ...rest,
      ...country,
      ...(newCode !== undefined && !existing?.code ? { code: newCode } : {}),
      ...(regionId !== undefined ? { regionId: regionId || null } : {}),
      ownership: own,
      franchiseeId: own === 'FRANCHISE' ? fr : null,
      costCenter: empty(dto.costCenter),
      warehouseCode: empty(dto.warehouseCode),
      cashAccount: empty(dto.cashAccount),
      paymentProvider: empty(dto.paymentProvider),
      ...(supplySourceId !== undefined ? { supplySourceId: supplySourceId || null } : {}),
      ...(status ? { status, isActive: status !== 'CLOSED' } : {}),
    };
  }

  /**
   * دولة الفرع: العملة منها، والمنطقة الزمنية منها ما لم تُحدَّد، والضريبة إلزامية خارج السعودية.
   * لا تتغير الدولة ولا المنطقة بعد أول بيع: تتغير معهما العملة وأيام العمل لطلبات مسجّلة.
   */
  private async countryData(
    dto: BranchDto,
    existing: { id: string; countryCode: string; timezone: string; taxRateBp: number | null } | null,
    v: { countryCode?: string; timezone?: string; taxRateBp?: number | null },
  ) {
    if (v.countryCode === undefined && v.timezone === undefined && v.taxRateBp === undefined) return {};
    const c = countryOf(v.countryCode ?? existing?.countryCode ?? 'SA');
    const tz = v.timezone?.trim() || (v.countryCode && v.countryCode !== existing?.countryCode ? c.timezone : existing?.timezone ?? c.timezone);
    if (!validTimezone(tz)) throw new BadRequestException('منطقة زمنية غير صحيحة');
    const tax = v.taxRateBp === undefined ? existing?.taxRateBp ?? null : v.taxRateBp;
    if (c.code !== 'SA' && tax == null) throw new BadRequestException(`حدد نسبة الضريبة لفرع في ${c.nameAr}`);
    if (existing && (c.code !== existing.countryCode || tz !== existing.timezone)) {
      if (await this.prisma.order.count({ where: { branchId: existing.id } })) {
        throw new BadRequestException('لا تتغير دولة الفرع أو منطقته الزمنية بعد أول بيع — أنشئ فرعًا جديدًا للدولة الأخرى');
      }
    }
    return { countryCode: c.code, currency: c.currency, timezone: tz, taxRateBp: c.code === 'SA' && tax === c.defaultTaxBp ? null : tax };
  }

  /** الدول المدعومة لنموذج الفرع (العملة والمنطقة الافتراضيتان) */
  @RequirePermission('org.branches')
  @Get('countries')
  countries() {
    return COUNTRIES;
  }

  // ───────────── الطاولات ─────────────

  @RequirePermission('org.branches')
  @Post('branches/:id/tables')
  async addTable(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TableDto) {
    await this.ownBranch(a, id);
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('اسم الطاولة مطلوب');
    if (await this.prisma.diningTable.findFirst({ where: { branchId: id, name }, select: { id: true } })) {
      throw new BadRequestException(`يوجد طاولة باسم «${name}» في هذا الفرع`);
    }
    return this.prisma.diningTable
      .create({ data: { ...dto, name, branchId: id } })
      .catch((e) => {
        // طلبان متزامنان بنفس الاسم: الفهرس الفريد يمنع الثاني
        if (e?.code === 'P2002') throw new BadRequestException(`يوجد طاولة باسم «${name}» في هذا الفرع`);
        throw e;
      });
  }

  @RequirePermission('org.branches')
  @Delete('tables/:id')
  async deleteTable(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const t = await this.prisma.diningTable.findFirst({ where: { id, branch: { companyId: a.companyId } } });
    if (!t) throw new NotFoundException();
    const used = await this.prisma.order.count({ where: { tableId: id } });
    if (used) throw new BadRequestException('لا يمكن حذف طاولة لها طلبات سابقة');
    return this.prisma.diningTable.delete({ where: { id } });
  }

  // ───────────── الأجهزة ─────────────

  /** ينشئ جهازًا ويُرجع رمزه مرة واحدة فقط — يُدخل في شاشة إعداد الكاشير */
  @RequirePermission('org.branches')
  @Post('devices')
  async createDevice(@CurrentAdmin() a: AdminContext, @Body() dto: DeviceDto) {
    await this.ownBranch(a, dto.branchId);
    const c = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { maxDevices: true } });
    if (c.maxDevices != null && dto.type !== 'KDS') {
      const active = await this.prisma.device.count({ where: { branch: { companyId: a.companyId }, type: 'CASHIER', apiTokenHash: { not: null } } });
      if (active >= c.maxDevices) throw new BadRequestException(`وصلت للحد الأقصى من أجهزة الكاشير في باقتك (${c.maxDevices}) — أوقف جهازًا قديمًا أو تواصل مع مزوّد النظام`);
    }
    const token = randomBytes(24).toString('hex');
    const device = await this.prisma.device.create({ data: { ...dto, number: await nextDeviceNumber(this.prisma, dto.branchId), apiTokenHash: hashToken(token) } });
    return { id: device.id, name: device.name, token };
  }

  /** رمز جديد للجهاز (الرمز القديم يتوقف فورًا) */
  @RequirePermission('org.branches')
  @Post('devices/:id/token')
  async resetToken(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.ownDevice(a, id);
    const token = randomBytes(24).toString('hex');
    await this.prisma.device.update({ where: { id }, data: { apiTokenHash: hashToken(token), unlinkedAt: null, ...CLEAR_UNLINK } });
    return { id, token };
  }

  // ───── فك ارتباط الجهاز (org/device-unlink.ts) ─────

  /** طلب فك الارتباط: الكاشير يتوقف عن فتح ورديات جديدة، ويعرض رمزًا بعد الإغلاق ورفع كل شيء */
  @RequirePermission('org.branches')
  @Post('devices/:id/unlink')
  async requestUnlink(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const d = await this.ownDevice(a, id);
    if (!d.apiTokenHash) throw new BadRequestException('الجهاز موقوف أو غير مربوط');
    if (d.type !== 'CASHIER') throw new BadRequestException('فك الارتباط بالرمز لأجهزة الكاشير؛ أوقف هذا الجهاز بدلًا من ذلك');
    const u = await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } });
    await this.prisma.device.update({ where: { id }, data: { ...CLEAR_UNLINK, unlinkRequestedAt: new Date(), unlinkRequestedBy: u?.name ?? null } });
    return this.unlinkStatus(id);
  }

  /** حالة الطلب للوحة: هل وصل للجهاز، وهل ظهر الرمز عليه، وما المعلّق */
  @RequirePermission('org.branches')
  @Get('devices/:id/unlink')
  async getUnlink(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.ownDevice(a, id);
    return this.unlinkStatus(id);
  }

  /** إلغاء الطلب: الجهاز يعود للعمل كالمعتاد */
  @RequirePermission('org.branches')
  @Delete('devices/:id/unlink')
  async cancelUnlink(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.ownDevice(a, id);
    await this.prisma.device.update({ where: { id }, data: CLEAR_UNLINK });
    return this.unlinkStatus(id);
  }

  /** تأكيد بالرمز الظاهر على الكاشير: يُلغى رمز الجهاز، وطلباته السابقة تبقى */
  @RequirePermission('org.branches')
  @Post('devices/:id/unlink/confirm')
  async confirmUnlink(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UnlinkConfirmDto) {
    const d = await this.ownDevice(a, id);
    if (!d.apiTokenHash || !unlinkActive(d.unlinkRequestedAt)) throw new BadRequestException('لا يوجد طلب فك ارتباط ساري لهذا الجهاز — اطلبه من جديد');
    if (!d.unlinkCodeHash || !codeActive(d.unlinkCodeAt)) throw new BadRequestException('لم يظهر رمز على الكاشير بعد، أو انتهت صلاحيته (يتجدد تلقائيًا على الكاشير)');
    if (d.unlinkAttempts >= UNLINK_MAX_ATTEMPTS) throw new BadRequestException('محاولات كثيرة — انتظر رمزًا جديدًا على الكاشير');
    if (hashUnlinkCode(id, dto.code) !== d.unlinkCodeHash) {
      const n = d.unlinkAttempts + 1;
      // بعد آخر محاولة يُلغى الرمز فيُصدر الكاشير غيره
      await this.prisma.device.update({ where: { id }, data: n >= UNLINK_MAX_ATTEMPTS ? { unlinkAttempts: 0, unlinkCodeHash: null, unlinkCodeAt: null } : { unlinkAttempts: n } });
      throw new BadRequestException('الرمز غير صحيح — تأكد أنه الظاهر على هذا الجهاز');
    }
    // الشروط تُعاد على الخادم: متصل الآن، لا معلّق، لا وردية مفتوحة
    if (!d.lastSeenAt || Date.now() - d.lastSeenAt.getTime() > UNLINK_SEEN_MS) throw new ConflictException('الجهاز غير متصل الآن — شغّله واتصل بالإنترنت ثم أعد المحاولة');
    if (d.pendingCount > 0) throw new ConflictException(`على الجهاز ${d.pendingCount} عملية لم تصل للخادم بعد`);
    if (await this.prisma.shift.count({ where: { deviceId: id, closedAt: null } })) throw new ConflictException('توجد وردية مفتوحة على الجهاز');
    await this.prisma.device.update({ where: { id }, data: { ...CLEAR_UNLINK, apiTokenHash: null, unlinkedAt: new Date() } });
    return { id, unlinked: true };
  }

  private async unlinkStatus(id: string) {
    const d = await this.prisma.device.findUniqueOrThrow({
      where: { id },
      select: { unlinkRequestedAt: true, unlinkRequestedBy: true, unlinkCodeAt: true, pendingCount: true, lastSeenAt: true, unlinkedAt: true },
    });
    const openShifts = await this.prisma.shift.count({ where: { deviceId: id, closedAt: null } });
    const requested = unlinkActive(d.unlinkRequestedAt);
    return {
      requested,
      requestedAt: requested ? d.unlinkRequestedAt : null,
      requestedBy: requested ? d.unlinkRequestedBy : null,
      codeShown: requested && codeActive(d.unlinkCodeAt),
      pending: d.pendingCount,
      openShifts,
      online: !!d.lastSeenAt && Date.now() - d.lastSeenAt.getTime() <= UNLINK_SEEN_MS,
      unlinkedAt: d.unlinkedAt,
    };
  }

  /** نسخ تطبيق الكاشير على الأجهزة الفعّالة، وأقل نسخة مسموحة */
  @RequirePermission('org.branches')
  @Get('devices/versions')
  async deviceVersions(@CurrentAdmin() a: AdminContext) {
    const co = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { cashierMinBuild: true } });
    const rows = await this.prisma.device.groupBy({
      by: ['appVersion', 'appBuild'],
      where: { branch: { companyId: a.companyId, ...(a.branchIds ? { id: { in: a.branchIds } } : {}) }, apiTokenHash: { not: null }, type: 'CASHIER' },
      _count: { _all: true },
      orderBy: { appBuild: 'desc' },
    });
    return {
      minBuild: co.cashierMinBuild,
      versions: rows.map((r) => ({
        version: r.appVersion, build: r.appBuild, devices: r._count._all,
        blocked: !!co.cashierMinBuild && (r.appBuild ?? 0) < co.cashierMinBuild,
      })),
    };
  }

  /** أقل نسخة مسموحة: الأجهزة الأقدم تتوقف عن البيع حتى تُحدَّث. null = بلا قيد */
  @RequirePermission('org.settings')
  @Put('devices/min-version')
  async setMinVersion(@CurrentAdmin() a: AdminContext, @Body() dto: MinVersionDto) {
    const build = dto.minBuild ?? null;
    if (build != null) {
      // حماية من إيقاف كل الفروع بالخطأ: لا يُشترط رقم أحدث من أحدث جهاز متصل
      const top = await this.prisma.device.aggregate({ where: { branch: { companyId: a.companyId }, apiTokenHash: { not: null } }, _max: { appBuild: true } });
      if (!top._max.appBuild || build > top._max.appBuild) throw new BadRequestException('لا يوجد جهاز بهذه النسخة بعد؛ حدّث جهازًا واحدًا على الأقل أولًا');
    }
    await this.prisma.company.update({ where: { id: a.companyId }, data: { cashierMinBuild: build } });
    return this.deviceVersions(a);
  }

  /** إيقاف الجهاز: يُلغى رمزه، وتبقى طلباته السابقة */
  @RequirePermission('org.branches')
  @Delete('devices/:id')
  async disableDevice(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.ownDevice(a, id);
    await this.prisma.device.update({ where: { id }, data: { apiTokenHash: null, ...CLEAR_UNLINK } });
    return { id, active: false };
  }

  // ───────────── الأدوار ─────────────

  @RequirePermission('org.users', 'import.data')
  @Get('permissions')
  permissions() {
    return PERMISSION_GROUPS.map((g) => ({ group: g.group, items: g.items.map(([key, label]) => ({ key, label })) }));
  }

  @RequirePermission('org.users')
  @Get('roles')
  roles(@CurrentAdmin() a: AdminContext) {
    return this.prisma.role.findMany({
      where: { companyId: a.companyId },
      orderBy: { name: 'asc' },
      include: { _count: { select: { users: true } } },
    });
  }

  @RequirePermission('org.users')
  @Post('roles')
  createRole(@CurrentAdmin() a: AdminContext, @Body() dto: RoleDto) {
    assertGrantable(a, dto.permissions);
    return this.prisma.role.create({ data: { name: dto.name, permissions: normalizePermissions(dto.permissions), companyId: a.companyId } });
  }

  @RequirePermission('org.users')
  @Put('roles/:id')
  async updateRole(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RoleDto) {
    const r = await this.prisma.role.findFirst({ where: { id, companyId: a.companyId }, include: { users: { select: { id: true } } } });
    if (!r) throw new NotFoundException();
    // لا يُعدَّل دور أعلى من صلاحيات المعدِّل (دور المالك مثلًا)، ولا يُمنح ما لا يملكه
    assertGrantable(a, r.permissions, 'هذا الدور فيه صلاحيات لا تملكها، فلا يمكنك تعديله');
    assertGrantable(a, dto.permissions);
    const perms = normalizePermissions(dto.permissions);
    // لا يُسحب «الكل» من آخر دور يملكه مدير نشط
    const updated = await this.prisma.$transaction(async (tx) => {
      await guardLastAdmin(tx, a.companyId, { role: { id, permissions: perms } });
      return tx.role.update({ where: { id }, data: { name: dto.name, permissions: perms } });
    });
    // الصلاحيات الجديدة تسري فورًا على جلسات أصحاب هذا الدور
    r.users.forEach((u) => forgetUser(u.id));
    return updated;
  }

  // ───────────── الموظفون ─────────────

  @RequirePermission('org.users')
  @Get('users')
  async users(@CurrentAdmin() a: AdminContext) {
    const list = await this.prisma.user.findMany({
      where: { companyId: a.companyId, isSystem: false },
      orderBy: { name: 'asc' },
      include: { role: true, branches: true },
    });
    return list.map(({ passwordHash, pinHash, pinSealed, branches, totpSecret, totpPending, totpRecovery, totpLastStep, totpEnabledAt, ...u }) => ({
      ...u,
      twoFactor: !!totpEnabledAt,
      hasPassword: !!passwordHash,
      hasPin: !!pinHash || !!pinSealed,
      /** رمز بالصيغة القديمة (SHA-256 بلا ملح): يُستحسن إعادة تعيينه */
      legacyPin: !!pinHash && !pinSealed,
      branchIds: branches.map((b) => b.branchId),
    }));
  }

  @RequirePermission('org.users')
  @Post('users')
  async createUser(@CurrentAdmin() a: AdminContext, @Body() dto: UserDto) {
    await this.checkUserRefs(a, dto);
    await assertEmailFree(this.prisma, dto.email);
    await this.checkPin(a, dto);
    const pw = passwordOf(dto);
    if (pw && (dto.isActive ?? true)) await this.checkUserLimit(a);
    const code = await this.userCode(a, dto.code);
    const user = await emailSafe(() => this.prisma.user.create({
      data: {
        companyId: a.companyId,
        code,
        roleId: dto.roleId,
        name: dto.name,
        email: dto.email?.toLowerCase() || null,
        ...(dto.phone !== undefined ? { phone: dto.phone.replace(/[^\d+]/g, '') || null } : {}),
        passwordHash: pw ? hashPassword(pw.password) : null,
        mustChangePassword: pw?.mustChange ?? false,
        ...(dto.pin ? pinData(dto.pin) : {}),
        isActive: dto.isActive ?? true,
        ...scopeData(dto),
        branches: { create: dto.branchIds.map((branchId) => ({ branchId })) },
      },
    }));
    await refreshPinKeys(this.prisma, user.id);
    // الكلمة المؤقتة تُعاد مرة واحدة هنا ولا تُخزَّن إلا مشفّرة
    return { id: user.id, ...(pw?.temp ? { tempPassword: pw.password } : {}) };
  }

  /** password و pin اختياريان: إن لم يُرسلا يبقى القديم */
  @RequirePermission('org.users')
  @Put('users/:id')
  async updateUser(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UserDto) {
    const existing = await this.prisma.user.findFirst({ where: { id, companyId: a.companyId, isSystem: false }, include: { role: { select: { permissions: true } } } });
    if (!existing) throw new NotFoundException();
    if (id === a.userId) {
      // لا يغيّر المستخدم دوره بنفسه (حتى لا يرفع صلاحياته)
      if (dto.roleId !== existing.roleId) throw new ForbiddenException('لا يمكنك تغيير دورك بنفسك');
    } else {
      // لا يُعدَّل موظف صلاحياته أعلى من صلاحيات المعدِّل (المالك مثلًا): كلمة مروره ورمزه ودوره
      assertGrantable(a, existing.role?.permissions ?? [], 'هذا الموظف لديه صلاحيات لا تملكها، فلا يمكنك تعديل حسابه');
    }
    await this.checkUserRefs(a, dto);
    await assertEmailFree(this.prisma, dto.email, id);
    await this.checkPin(a, dto, id);
    if (id === a.userId && dto.isActive === false) throw new BadRequestException('لا يمكنك إيقاف حسابك');
    keepCode(existing.code, dto.code);
    const code = existing.code ? undefined : await this.userCode(a, dto.code, id);
    const pw = passwordOf(dto);
    const willLogin = (dto.isActive ?? true) && (!!pw || !!existing.passwordHash);
    const couldLogin = existing.isActive && !!existing.passwordHash;
    if (willLogin && !couldLogin) await this.checkUserLimit(a, id);
    // كلمة مرور جديدة أو إيقاف → تنتهي جلساته المفتوحة على كل الأجهزة
    const resetTfa = !!dto.resetTwoFactor && !!existing.totpEnabledAt;
    const revoke = !!pw || resetTfa || (existing.isActive && dto.isActive === false);
    await emailSafe(() => this.prisma.$transaction(async (tx) => {
      // لا يُوقَف آخر مدير ولا يُنقل إلى دور بلا «الكل»
      await guardLastAdmin(tx, a.companyId, { user: { id, isActive: dto.isActive ?? true, roleId: dto.roleId } });
      await tx.userBranch.deleteMany({ where: { userId: id } });
      return tx.user.update({
        where: { id },
        data: {
          roleId: dto.roleId,
          name: dto.name,
          email: dto.email?.toLowerCase() || null,
          ...(dto.phone !== undefined ? { phone: dto.phone.replace(/[^\d+]/g, '') || null } : {}),
          isActive: dto.isActive ?? true,
          ...(code ? { code } : {}),
          ...(pw ? { passwordHash: hashPassword(pw.password), mustChangePassword: pw.mustChange } : {}),
          ...(dto.pin ? pinData(dto.pin) : {}),
          ...(resetTfa ? TFA_OFF : {}),
          ...(revoke && id !== a.userId ? { tokenVersion: { increment: 1 } } : {}),
          ...scopeData(dto),
          branches: { create: dto.branchIds.map((branchId) => ({ branchId })) },
        },
      });
    }));
    // مفاتيح الرمز لفروعه (تغيّر الرمز أو الفروع)
    await refreshPinKeys(this.prisma, id);
    forgetUser(id);
    forgetScope(id);
    return { id, ...(pw?.temp ? { tempPassword: pw.password } : {}) };
  }

  // ───────────── أدوات ─────────────

  /** كود الموظف: اليدوي بعد التحقق، أو التالي تلقائيًا */
  private async userCode(a: AdminContext, sent?: string, self?: string) {
    const taken = async (c: string) => !!(await this.prisma.user.count({ where: { companyId: a.companyId, code: c, ...(self ? { id: { not: self } } : {}) } }));
    if (!sent?.trim()) return nextCode(this.prisma, a.companyId, 'EMP', taken);
    const c = checkCode(sent, 'EMP');
    if (await taken(c)) throw new BadRequestException(`الكود ${c} مستخدم لموظف آخر`);
    return c;
  }

  private async ownBranch(a: AdminContext, id: string) {
    const b = await this.prisma.branch.findFirst({ where: { id, companyId: a.companyId } });
    if (!b) throw new NotFoundException('الفرع غير موجود');
    return b;
  }

  private async ownDevice(a: AdminContext, id: string) {
    const d = await this.prisma.device.findFirst({ where: { id, branch: { companyId: a.companyId } } });
    if (!d) throw new NotFoundException('الجهاز غير موجود');
    return d;
  }

  /** حد مستخدمي لوحة التحكم في باقة المنشأة */
  private async checkUserLimit(a: AdminContext, excludeId?: string) {
    const c = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { maxUsers: true } });
    if (c.maxUsers == null) return;
    const n = await this.prisma.user.count({
      where: { companyId: a.companyId, isActive: true, passwordHash: { not: null }, ...(excludeId ? { id: { not: excludeId } } : {}) },
    });
    if (n >= c.maxUsers) throw new BadRequestException(`باقتك تسمح بـ ${c.maxUsers} مستخدمين للوحة التحكم — أوقف مستخدمًا أو تواصل مع مزوّد النظام للترقية`);
  }

  private async checkUserRefs(a: AdminContext, dto: UserDto) {
    const role = await this.prisma.role.findFirst({ where: { id: dto.roleId, companyId: a.companyId } });
    if (!role) throw new BadRequestException('الدور غير موجود');
    // لا يُسنَد لموظف دور فيه صلاحيات لا يملكها من يُسنده
    assertGrantable(a, role.permissions, 'لا يمكنك إسناد دور فيه صلاحيات لا تملكها');
    const n = await this.prisma.branch.count({ where: { id: { in: dto.branchIds }, companyId: a.companyId } });
    if (n !== new Set(dto.branchIds).size) throw new BadRequestException('فرع غير صحيح');
    const s = dto.dataScope ?? 'ALL';
    if (s === 'REGION' && !(dto.scopeRegionId && (await this.prisma.region.count({ where: { id: dto.scopeRegionId, companyId: a.companyId } })))) {
      throw new BadRequestException('اختر المنطقة التي يراها المستخدم');
    }
    if (s === 'FRANCHISEE' && !(dto.scopeFranchiseeId && (await this.prisma.franchisee.count({ where: { id: dto.scopeFranchiseeId, companyId: a.companyId } })))) {
      throw new BadRequestException('اختر شركة الامتياز التي يراها المستخدم');
    }
    if (s === 'BRANCHES' && !dto.branchIds.length) throw new BadRequestException('حدد فرعًا واحدًا على الأقل للمستخدم');
    // فروع العمل تكون من داخل نطاق البيانات: لا يعمل موظف امتياز في فرع لا يراه
    if ((s === 'FRANCHISEE' || s === 'REGION') && dto.branchIds.length) {
      let inScope: Set<string>;
      if (s === 'FRANCHISEE') {
        const b = await this.prisma.branch.findMany({ where: { companyId: a.companyId, franchiseeId: dto.scopeFranchiseeId! }, select: { id: true } });
        inScope = new Set(b.map((x) => x.id));
      } else {
        const all = await this.prisma.region.findMany({ where: { companyId: a.companyId }, select: { id: true, parentId: true } });
        const ids = new Set([dto.scopeRegionId!]);
        for (let grew = true; grew;) {
          grew = false;
          for (const r of all) if (r.parentId && ids.has(r.parentId) && !ids.has(r.id)) { ids.add(r.id); grew = true; }
        }
        const b = await this.prisma.branch.findMany({ where: { companyId: a.companyId, regionId: { in: [...ids] } }, select: { id: true } });
        inScope = new Set(b.map((x) => x.id));
      }
      if (dto.branchIds.some((id) => !inScope.has(id))) {
        throw new BadRequestException(s === 'FRANCHISEE' ? 'فروع العمل يجب أن تكون من فروع شركة الامتياز المختارة' : 'فروع العمل يجب أن تكون من فروع المنطقة المختارة');
      }
    }
    // مدير النظام (كل الصلاحيات) يرى كل الفروع دائمًا
    if (s !== 'ALL' && role.permissions.includes('*')) throw new BadRequestException('دور «مدير النظام» يرى كل الفروع؛ اختر دورًا آخر لحصر النطاق');
  }

  /** الرمز الجديد: قوته بحسب صلاحيات الدور، وتفرده داخل كل فرع من فروع الموظف (الكاشير يتعرّف عليه من رمزه) */
  private async checkPin(a: AdminContext, dto: UserDto, exceptId?: string) {
    if (!dto.pin) return;
    const role = await this.prisma.role.findFirst({ where: { id: dto.roleId, companyId: a.companyId }, select: { permissions: true } });
    assertPinStrength(dto.pin, role?.permissions ?? []);
    await assertPinFree(this.prisma, a.companyId, dto.pin, dto.branchIds, exceptId);
  }
}

/**
 * منع تصعيد الصلاحيات: لا يمنح المستخدم (في دور أو بإسناد دور) إلا صلاحيات يملكها هو.
 * كل الصلاحيات (*) للمالك فقط.
 */
export function assertGrantable(a: AdminContext, perms: string[], message?: string) {
  if (a.permissions.includes('*')) return;
  const want = normalizePermissions(perms);
  if (want.includes('*')) throw new ForbiddenException(message ?? 'منح كل الصلاحيات للمالك فقط');
  const have = new Set(normalizePermissions(a.permissions));
  const extra = want.filter((p) => !have.has(p));
  if (extra.length) {
    throw new ForbiddenException(message ?? `لا يمكنك منح صلاحيات لا تملكها: ${extra.map((p) => PERMISSIONS[p] ?? p).join('، ')}`);
  }
}

/**
 * البريد يُستخدم للدخول على مستوى المنصة كلها، فيجب ألا يتكرر بين المنشآت
 * (وإلا أخذ الدخول أول حساب يطابق، وأمكن لمنشأة أن تُغلق الدخول على مالك منشأة أخرى).
 */
export async function assertEmailFree(prisma: PrismaService, email?: string | null, exceptUserId?: string) {
  const e = email?.trim().toLowerCase();
  if (!e) return;
  // بلا تفريق بين الحروف الكبيرة والصغيرة (حسابات قديمة حُفظت بحروف كبيرة)
  const other = await prisma.user.findFirst({ where: { email: { equals: e, mode: 'insensitive' }, ...(exceptUserId ? { id: { not: exceptUserId } } : {}) }, select: { id: true } });
  if (other) throw new BadRequestException(EMAIL_TAKEN);
}

const EMAIL_TAKEN = 'هذا البريد مستخدم لحساب آخر — استخدم بريدًا مختلفًا';

/** طلبان متزامنان (ضغطتان على «حفظ») يجتازان الفحص معًا: قيد التفرد في القاعدة يرفض الثاني — نعرضه رسالة لا خطأ خادم */
export async function emailSafe<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && String(e.meta?.target ?? '').includes('email')) {
      throw new BadRequestException(EMAIL_TAKEN);
    }
    throw e;
  }
}
