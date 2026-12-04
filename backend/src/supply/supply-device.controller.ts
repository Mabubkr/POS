import { Body, Controller, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { PettyService } from './petty.service';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsNumberString, IsOptional, IsString, IsUUID, ValidateNested } from 'class-validator';
import { CurrentDevice, DeviceAuthGuard, DeviceContext } from '../auth/device-auth.guard';
import { can } from '../auth/permissions';
import { PrismaService } from '../prisma/prisma.service';
import { AdjustLineDto, PoReceivedLineDto, ReceivedLineDto } from './supply.controller';
import { PurchaseOrdersService } from './purchase-orders.service';
import { Actor, SupplyService } from './supply.service';
import { reasonsOf } from '../org/reasons';

class DeviceLineDto {
  @IsUUID() itemId: string;
  @IsNumberString() quantity: string;
  @IsOptional() @IsNumberString() suggestedQty?: string | null;
}

class DeviceRequestDto {
  @IsUUID() userId: string;
  @IsOptional() @IsBoolean() urgent?: boolean;
  @IsOptional() @IsString() note?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => DeviceLineDto) lines: DeviceLineDto[];
}

class DeviceAdjustDto {
  @IsUUID() userId: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => AdjustLineDto) lines: AdjustLineDto[];
}

class DeviceReceiveDto {
  @IsUUID() userId: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => ReceivedLineDto) lines: ReceivedLineDto[];
}

/** استلام توصيل المورد (أمر شراء): يقبل سعر الاستلام إن اختلف */
class DevicePoReceiveDto {
  @IsUUID() userId: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => PoReceivedLineDto) lines: PoReceivedLineDto[];
}

/** التوريد من جهاز الكاشير: الطلب المقترح، وإرسال الطلب، واستلام ما وصل — بموظف مسجّل في الفرع وصلاحيته */
@Controller('sync/supply')
@UseGuards(DeviceAuthGuard)
export class SupplyDeviceController {
  constructor(
    private readonly supply: SupplyService, private readonly po: PurchaseOrdersService, private readonly prisma: PrismaService,
    private readonly petty: PettyService,
  ) {}

  private async actor(d: DeviceContext, userId: string, perm: string): Promise<Actor> {
    const u = await this.prisma.user.findFirst({
      where: { id: userId, companyId: d.companyId, isActive: true, branches: { some: { branchId: d.branchId } } },
      select: { role: { select: { permissions: true } } },
    });
    if (!u || !can(u.role?.permissions ?? [], [perm])) throw new ForbiddenException('لا تملك صلاحية هذه العملية');
    return { companyId: d.companyId, userId, branchIds: [d.branchId], via: 'CASHIER', franchiseeId: await this.owner(d) };
  }

  /** فرع امتياز: الكاشير يرى طلبات شركته الحالية فقط (لا طلبات مالك سابق للفرع) */
  private async owner(d: DeviceContext) {
    return (await this.prisma.branch.findUnique({ where: { id: d.branchId }, select: { franchiseeId: true } }))?.franchiseeId ?? null;
  }

  /** الطلب المقترح والطلبات المفتوحة لهذا الفرع */
  @Get()
  async overview(@CurrentDevice() d: DeviceContext) {
    const a: Actor = { companyId: d.companyId, branchIds: [d.branchId], via: 'CASHIER', franchiseeId: await this.owner(d) };
    const [suggestion, open, deliveries, flow, petty, shortReasons] = await Promise.all([
      this.supply.suggest(d.companyId, d.branchId),
      this.supply.list(a, { branchId: d.branchId, limit: 30 }),
      this.po.forBranch(d.companyId, d.branchId),
      this.supply.flow(d.companyId),
      this.petty.list(a, { branchId: d.branchId, limit: 15 }),
      // أسباب النقص عند الاستلام من الإعدادات (قائمة قابلة للتحرير)
      reasonsOf(this.prisma, d.companyId, 'RECEIPT_SHORT'),
    ]);
    const mine = open.filter((r) => r.branchId === d.branchId && !['RECEIVED', 'CANCELLED', 'REJECTED'].includes(r.status));
    const recent = open.filter((r) => r.branchId === d.branchId && ['RECEIVED', 'REJECTED'].includes(r.status)).slice(0, 5);
    // إعداد سعر الاستلام: هل يظهر حقل السعر في استلام توريد المورّد، وهل يحتاج اعتمادًا
    // والمشتريات النقدية: هل تظهر، وحد الاعتماد التلقائي، وآخر ما سُجّل في الفرع
    return {
      suggestion, open: mine, recent, deliveries, receivePrice: flow.receivePrice, pettyPurchase: flow.pettyPurchase,
      shortReasons: shortReasons.map((r) => ({ code: r.code, label: r.label, requiresNote: r.requiresNote })),
      petty: petty.map((p) => ({
        id: p.id, number: p.number, total: p.total, status: p.status, pendingReason: p.pendingReason, vendorName: p.vendorName,
        hasReceipt: !!p.receiptUrl, createdAt: p.createdAt, decisionNote: p.decisionNote, lines: p.lines.map((l) => l.name),
      })),
    };
  }

  /** صورة إيصال المشتريات النقدية بعد مزامنتها */
  @Post('petty/:id/receipt')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 4 * 1024 * 1024 } }))
  receipt(@CurrentDevice() d: DeviceContext, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: { mimetype: string; buffer: Buffer }) {
    return this.petty.attachReceipt({ companyId: d.companyId, branchIds: [d.branchId], via: 'CASHIER' }, id, file);
  }

  @Get('requests/:id')
  get(@CurrentDevice() d: DeviceContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.supply.get({ companyId: d.companyId, branchIds: [d.branchId] }, id);
  }

  @Post('requests')
  async create(@CurrentDevice() d: DeviceContext, @Body() dto: DeviceRequestDto) {
    const a = await this.actor(d, dto.userId, 'supply.request');
    return this.supply.create(a, { branchId: d.branchId, urgent: dto.urgent, note: dto.note, lines: dto.lines, submit: true });
  }

  @Post('requests/:id/receive')
  @HttpCode(200)
  async receive(@CurrentDevice() d: DeviceContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DeviceReceiveDto) {
    const a = await this.actor(d, dto.userId, 'supply.receive');
    return this.supply.receive(a, id, { lines: dto.lines });
  }

  /** توريد المورّد المباشر: تعديل كميات الفرع قبل الموعد */
  @Post('deliveries/:id/adjust')
  @HttpCode(200)
  async adjust(@CurrentDevice() d: DeviceContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DeviceAdjustDto) {
    const a = await this.actor(d, dto.userId, 'supply.request');
    return this.po.adjust(a, id, dto.lines);
  }

  /** استلام توريد المورّد في الفرع */
  @Post('deliveries/:id/receive')
  @HttpCode(200)
  async receiveDelivery(@CurrentDevice() d: DeviceContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DevicePoReceiveDto) {
    const a = await this.actor(d, dto.userId, 'supply.receive');
    return this.po.receive(a, id, d.branchId, dto.lines);
  }
}
