import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Put, Query, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { SupplyStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsNumberString, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';
import { branchesOf, dateRange, pageOf, WinQuery } from '../common/list-window';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { assertBranch } from '../auth/scope';
import { Actor, SupplyService } from './supply.service';
import { PurchaseOrdersService } from './purchase-orders.service';
import { PettyService } from './petty.service';
import { CreditNotesService } from './credit-notes';

class LineDto {
  @IsUUID() itemId: string;
  @IsNumberString() quantity: string;
  @IsOptional() @IsNumberString() suggestedQty?: string | null;
}

class RequestDto {
  @IsUUID() branchId: string;
  @IsOptional() @IsUUID() sourceId?: string | null;
  @IsOptional() @IsBoolean() urgent?: boolean;
  @IsOptional() @IsString() note?: string;
  @IsOptional() @IsBoolean() submit?: boolean;
  @IsArray() @ValidateNested({ each: true }) @Type(() => LineDto) lines: LineDto[];
}

class DraftDto {
  @IsOptional() @IsBoolean() urgent?: boolean;
  @IsOptional() @IsString() note?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => LineDto) lines: LineDto[];
}

class ApprovedLineDto {
  @IsUUID() lineId: string;
  @IsNumberString() approvedQty: string;
}

class ReviewDto {
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ApprovedLineDto) lines?: ApprovedLineDto[];
  @IsOptional() @IsString() note?: string;
}

class RejectDto {
  @IsString() @MinLength(2) reason: string;
}

class IssuedLineDto {
  @IsUUID() lineId: string;
  @IsNumberString() issuedQty: string;
}

class IssueDto {
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => IssuedLineDto) lines?: IssuedLineDto[];
  @IsOptional() @IsString() handedTo?: string;
}

export class ReceivedLineDto {
  @IsUUID() lineId: string;
  @IsNumberString() receivedQty: string;
  @IsOptional() @IsString() shortReason?: string;
  @IsOptional() @IsString() @MaxLength(30) shortReasonCode?: string;
  @IsOptional() @IsDateString() expiryDate?: string;
  /** فرع امتياز: سعر الوحدة الأساسية (هللة) كما في الفاتورة بعد الخصم، إن اختلف عن سعر الفاتورة */
  @IsOptional() @IsNumberString() unitPrice?: string;
  @IsOptional() @IsString() @MaxLength(200) priceReason?: string;
}

export class ReceiveDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => ReceivedLineDto) lines: ReceivedLineDto[];
}

class ParRowDto {
  @IsUUID() itemId: string;
  @IsOptional() @IsNumberString() minQty?: string | null;
  @IsOptional() @IsNumberString() maxQty?: string | null;
}

class BulkParRowDto {
  @IsUUID() itemId: string;
  @IsNumberString() minQty: string;
  @IsNumberString() maxQty: string;
}

class BulkParDto {
  @IsArray() @ArrayMaxSize(200) @IsUUID('all', { each: true }) branchIds: string[];
  @IsArray() @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => BulkParRowDto) rows: BulkParRowDto[];
  @IsOptional() @IsBoolean() overwrite?: boolean;
}

class AutoParDto {
  @IsArray() @ArrayMaxSize(200) @IsUUID('all', { each: true }) branchIds: string[];
  @IsNumber() @Min(0) @Max(365) minDays: number;
  @IsNumber() @Min(0.5) @Max(365) maxDays: number;
  @IsOptional() @IsBoolean() overwrite?: boolean;
}

class ParDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => ParRowDto) rows: ParRowDto[];
}

class PriceDto {
  @IsUUID() itemId: string;
  @IsString() unitPrice: string;
}

class PriceListDto {
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsUUID() franchiseeId?: string | null;
  @IsDateString() validFrom: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsArray() @ValidateNested({ each: true }) @Type(() => PriceDto) prices: PriceDto[];
}

class StagesDto {
  @IsBoolean() review: boolean;
  @IsBoolean() approve: boolean;
}

class CoverDto {
  @IsInt() @Min(1) @Max(90) owned: number;
  @IsInt() @Min(1) @Max(90) franchise: number;
}

class ReceivePriceDto {
  @IsIn(['OFF', 'DIRECT', 'APPROVAL']) mode: 'OFF' | 'DIRECT' | 'APPROVAL';
  @IsNumber() @Min(0) @Max(100) tolerancePct: number;
}

class PettyFlowDto {
  @IsBoolean() enabled: boolean;
  /** هللة */
  @IsInt() @Min(0) @Max(100_000_00) autoLimit: number;
  @IsBoolean() requireReceipt: boolean;
}

class FranchiseShortDto {
  @IsIn(['OFF', 'AUTO', 'APPROVAL']) mode: 'OFF' | 'AUTO' | 'APPROVAL';
  @IsNumber() @Min(0) @Max(100) tolerancePct: number;
}

class FlowDto {
  @ValidateNested() @Type(() => StagesDto) owned: StagesDto;
  @ValidateNested() @Type(() => StagesDto) franchise: StagesDto;
  @ValidateNested() @Type(() => CoverDto) coverDays: CoverDto;
  @IsOptional() @ValidateNested() @Type(() => ReceivePriceDto) receivePrice?: ReceivePriceDto;
  @IsOptional() @ValidateNested() @Type(() => PettyFlowDto) pettyPurchase?: PettyFlowDto;
  @IsOptional() @ValidateNested() @Type(() => FranchiseShortDto) franchiseShort?: FranchiseShortDto;
}

class PoLineDto {
  @IsUUID() branchId: string;
  @IsUUID() itemId: string;
  @IsNumberString() quantity: string;
  @IsOptional() @IsNumberString() unitPrice?: string;
  @IsOptional() @IsInt() @Min(0) @Max(5000) taxRateBp?: number;
}

class PoDto {
  @IsUUID() supplierId: string;
  @IsDateString() deliveryDate: string;
  @IsOptional() @IsDateString() adjustUntil?: string | null;
  @IsOptional() @IsString() notes?: string;
  @IsOptional() @IsBoolean() send?: boolean;
  @IsArray() @ValidateNested({ each: true }) @Type(() => PoLineDto) lines: PoLineDto[];
}

class RepeatDto {
  @IsArray() @IsDateString({}, { each: true }) dates: string[];
}

class PoInvoiceDto {
  @IsOptional() @IsString() supplierInvoiceNo?: string;
  @IsDateString() date: string;
  @IsOptional() @IsUUID() branchId?: string;
}

export class AdjustLineDto {
  @IsUUID() lineId: string;
  @IsNumberString() quantity: string;
}

class AdjustDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => AdjustLineDto) lines: AdjustLineDto[];
}

/** استلام سطر أمر شراء: الكمية، وسعر الوحدة الفعلي إن اختلف عن الأمر (هللة لكل وحدة أساسية قبل الضريبة) */
export class PoReceivedLineDto extends ReceivedLineDto {
  @IsOptional() @IsNumberString() unitPrice?: string;
  @IsOptional() @IsString() @MaxLength(200) priceReason?: string;
}

class PoReceiveDto {
  @IsUUID() branchId: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => PoReceivedLineDto) lines: PoReceivedLineDto[];
}

class CreditLineDto {
  @IsUUID() lineId: string;
  /** هللة قبل الضريبة */
  @IsInt() @Min(0) amount: number;
}

class CreditNoteDto {
  @IsString() @MinLength(2) @MaxLength(200) reason: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => CreditLineDto) lines: CreditLineDto[];
}

class PriceDecisionDto {
  @IsBoolean() approve: boolean;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}

const actor = (a: AdminContext): Actor => ({ companyId: a.companyId, userId: a.userId, branchIds: a.branchIds ?? null, via: 'DASHBOARD', franchiseeId: a.franchiseeId ?? null });

/** التوريد للفروع: الطلب ← المراجعة (المبيعات) ← الاعتماد (المالية) ← الصرف (المستودع) ← الاستلام (الفرع) */
@Controller('admin/supply')
@UseGuards(AdminAuthGuard)
export class SupplyController {
  constructor(
    private readonly supply: SupplyService, private readonly po: PurchaseOrdersService,
    private readonly pettyService: PettyService, private readonly notes: CreditNotesService,
  ) {}

  // ───── أوامر الشراء للفروع (المورّد يوصّل مباشرة) ─────

  @RequirePermission('inventory.purchases', 'supply.receive', 'supply.request')
  @Get('purchase-orders')
  orders(@CurrentAdmin() a: AdminContext, @Query('status') status?: string, @Query('from') from?: string, @Query('to') to?: string, @Query() w: WinQuery = {}) {
    dateRange(w);
    return this.po.list(actor(a), { status, from, to, branchId: w.branchId, ...pageOf(w) });
  }

  @RequirePermission('inventory.purchases', 'supply.receive', 'supply.request')
  @Get('purchase-orders/:id')
  order(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.po.get(actor(a), id);
  }

  @RequirePermission('inventory.purchases')
  @Post('purchase-orders')
  createOrder(@CurrentAdmin() a: AdminContext, @Body() dto: PoDto) {
    assertBranch(a, ...dto.lines.map((l) => l.branchId));
    return this.po.create(actor(a), dto);
  }

  @RequirePermission('inventory.purchases')
  @Put('purchase-orders/:id')
  updateOrder(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PoDto) {
    assertBranch(a, ...dto.lines.map((l) => l.branchId));
    return this.po.update(actor(a), id, dto);
  }

  @RequirePermission('inventory.purchases')
  @Post('purchase-orders/:id/send')
  sendOrder(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.po.send(actor(a), id);
  }

  @RequirePermission('inventory.purchases')
  @Post('purchase-orders/:id/cancel')
  cancelOrder(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.po.cancel(actor(a), id);
  }

  @RequirePermission('inventory.purchases')
  @Post('purchase-orders/:id/repeat')
  repeatOrder(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RepeatDto) {
    return this.po.repeat(actor(a), id, dto.dates);
  }

  @RequirePermission('inventory.purchases')
  @Post('purchase-orders/:id/invoice')
  invoiceOrder(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PoInvoiceDto) {
    return this.po.invoice(actor(a), id, dto);
  }

  @RequirePermission('supply.request')
  @Put('purchase-orders/:id/adjust')
  adjustOrder(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AdjustDto) {
    return this.po.adjust(actor(a), id, dto.lines);
  }

  @RequirePermission('supply.receive')
  @Post('purchase-orders/:id/receive')
  receiveOrder(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PoReceiveDto) {
    return this.po.receive(actor(a), id, dto.branchId, dto.lines);
  }

  /** فروق أسعار الاستلام بانتظار الاعتماد */
  @RequirePermission('inventory.purchases', 'supply.approve')
  @Get('receive-prices/pending')
  pendingPrices(@CurrentAdmin() a: AdminContext) {
    return this.po.pendingPrices(actor(a));
  }

  @RequirePermission('inventory.purchases', 'supply.approve')
  @Post('purchase-orders/:id/lines/:lineId/price')
  decidePrice(
    @CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Param('lineId', ParseUUIDPipe) lineId: string, @Body() dto: PriceDecisionDto,
  ) {
    return this.po.decidePrice(actor(a), id, lineId, dto.approve, dto.note);
  }

  // ───── المشتريات النقدية من الفروع (بقالة من الدرج) ─────

  @RequirePermission('inventory.purchases', 'supply.approve', 'supply.receive')
  @Get('petty')
  petty(@CurrentAdmin() a: AdminContext, @Query('status') status?: string, @Query('branchId') branchId?: string, @Query('from') from?: string, @Query('to') to?: string) {
    if (branchId) assertBranch(a, branchId);
    dateRange({ from, to }); // تاريخ غير صحيح = 400 (كان يصل إلى القاعدة فيصير 500)
    return this.pettyService.list(actor(a), { status, branchId, from, to });
  }

  @RequirePermission('inventory.purchases', 'supply.approve')
  @Post('petty/:id/decide')
  decidePetty(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PriceDecisionDto) {
    return this.pettyService.decide(actor(a), id, dto.approve, dto.note);
  }

  @RequirePermission('inventory.purchases', 'supply.approve', 'supply.receive')
  @Post('petty/:id/receipt')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 4 * 1024 * 1024 } }))
  pettyReceipt(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: { mimetype: string; buffer: Buffer }) {
    return this.pettyService.attachReceipt(actor(a), id, file);
  }

  // ───── الإشعارات الدائنة على فواتير توريد الامتياز ─────

  @RequirePermission('supply.approve', 'supply.review', 'franchise.fees')
  @Get('credit-notes')
  creditNotes(@CurrentAdmin() a: AdminContext, @Query('status') status?: string, @Query('requestId') requestId?: string, @Query() w: WinQuery = {}) {
    return this.notes.list(actor(a), { status, requestId, ...pageOf(w, 200) });
  }

  @RequirePermission('supply.approve', 'supply.review')
  @Post('requests/:id/credit-notes')
  createCreditNote(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreditNoteDto) {
    return this.notes.createManual(actor(a), id, dto);
  }

  @RequirePermission('supply.approve')
  @Post('credit-notes/:id/decide')
  decideCreditNote(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PriceDecisionDto) {
    return this.notes.decide(actor(a), id, dto.approve, dto.note);
  }

  // ───── الإعدادات ─────

  @RequirePermission('supply.settings', 'supply.request', 'supply.review', 'supply.approve', 'supply.issue', 'supply.receive')
  @Get('flow')
  flow(@CurrentAdmin() a: AdminContext) {
    return this.supply.flow(a.companyId);
  }

  @RequirePermission('supply.settings')
  @Put('flow')
  setFlow(@CurrentAdmin() a: AdminContext, @Body() dto: FlowDto) {
    if (a.branchIds) throw new ForbiddenException('مراحل الاعتماد للإدارة المركزية');
    return this.supply.setFlow(a.companyId, dto);
  }

  @RequirePermission('supply.settings', 'supply.request')
  @Get('par-levels/:branchId')
  pars(@CurrentAdmin() a: AdminContext, @Param('branchId', ParseUUIDPipe) branchId: string) {
    assertBranch(a, branchId);
    return this.supply.parLevels(a.companyId, branchId);
  }

  @RequirePermission('supply.settings')
  @Put('par-levels/:branchId')
  setPars(@CurrentAdmin() a: AdminContext, @Param('branchId', ParseUUIDPipe) branchId: string, @Body() dto: ParDto) {
    assertBranch(a, branchId);
    return this.supply.setParLevels(a.companyId, branchId, dto.rows);
  }

  @RequirePermission('supply.settings')
  @Post('par-levels/bulk')
  bulkPars(@CurrentAdmin() a: AdminContext, @Body() dto: BulkParDto) {
    for (const id of dto.branchIds) assertBranch(a, id);
    return this.supply.bulkParLevels(a.companyId, dto.branchIds, dto.rows, dto.overwrite ?? false);
  }

  @RequirePermission('supply.settings')
  @Post('par-levels/auto')
  autoPars(@CurrentAdmin() a: AdminContext, @Body() dto: AutoParDto) {
    for (const id of dto.branchIds) assertBranch(a, id);
    return this.supply.autoParLevels(a.companyId, dto.branchIds, dto.minDays, dto.maxDays, dto.overwrite ?? false);
  }

  @RequirePermission('supply.settings', 'supply.review', 'supply.approve')
  @Get('price-lists')
  priceLists(@CurrentAdmin() a: AdminContext) {
    return this.supply.priceLists(a.companyId, { branchIds: a.branchIds ?? null, franchiseeId: a.franchiseeId });
  }

  @RequirePermission('supply.settings', 'supply.review', 'supply.approve')
  @Get('price-lists/:listId')
  priceList(@CurrentAdmin() a: AdminContext, @Param('listId', ParseUUIDPipe) id: string) {
    return this.supply.priceList(a.companyId, id, { branchIds: a.branchIds ?? null, franchiseeId: a.franchiseeId });
  }

  @RequirePermission('supply.settings')
  @Post('price-lists')
  createPriceList(@CurrentAdmin() a: AdminContext, @Body() dto: PriceListDto) {
    if (a.branchIds) throw new ForbiddenException('قوائم الأسعار للإدارة المركزية');
    return this.supply.savePriceList(a.companyId, null, dto);
  }

  @RequirePermission('supply.settings')
  @Put('price-lists/:listId')
  updatePriceList(@CurrentAdmin() a: AdminContext, @Param('listId', ParseUUIDPipe) id: string, @Body() dto: PriceListDto) {
    if (a.branchIds) throw new ForbiddenException('قوائم الأسعار للإدارة المركزية');
    return this.supply.savePriceList(a.companyId, id, dto);
  }

  /** التزام فروع الامتياز بالشراء من المنشأة: الاستهلاك النظري مقابل المتاح من توريدها */
  @RequirePermission('franchise.fees', 'supply.settings')
  @Get('compliance')
  compliance(@CurrentAdmin() a: AdminContext, @Query('from') from?: string, @Query('to') to?: string) {
    const end = to ? new Date(`${to.slice(0, 10)}T00:00:00Z`) : new Date();
    const start = from ? new Date(`${from.slice(0, 10)}T00:00:00Z`) : new Date(end.getTime() - 30 * 86400_000);
    if (to) end.setUTCDate(end.getUTCDate() + 1);
    if (!(start < end)) throw new BadRequestException('فترة غير صحيحة');
    return this.supply.compliance(actor(a), start, end);
  }

  /** الدفعات المنتهية والقريبة من الانتهاء في موقع (افتراضيًا خلال 7 أيام) */
  @RequirePermission('supply.issue', 'supply.receive', 'supply.request', 'supply.settings')
  @Get('expiring/:branchId')
  expiring(@CurrentAdmin() a: AdminContext, @Param('branchId', ParseUUIDPipe) branchId: string, @Query('days') days?: string) {
    const d = days === undefined ? 7 : Number(days);
    if (!Number.isInteger(d) || d < 0 || d > 365) throw new BadRequestException('عدد الأيام بين 0 و365');
    return this.supply.expiring(actor(a), branchId, d);
  }

    // ───── الطلبات ─────

  @RequirePermission('supply.request')
  @Get('suggest/:branchId')
  suggest(@CurrentAdmin() a: AdminContext, @Param('branchId', ParseUUIDPipe) branchId: string) {
    assertBranch(a, branchId);
    return this.supply.suggest(a.companyId, branchId);
  }

  @RequirePermission('supply.request', 'supply.review', 'supply.approve', 'supply.issue', 'supply.receive')
  @Get('requests')
  list(
    @CurrentAdmin() a: AdminContext,
    @Query('waiting') waiting?: string,
    @Query('branchId') branchId?: string,
    @Query('status') status?: SupplyStatus,
    @Query('state') state?: string,
    @Query() w: WinQuery = {},
  ) {
    dateRange(w);
    return this.supply.list(actor(a), { waiting, branchId, status, state, from: w.from, to: w.to, ...pageOf(w, 200) });
  }

  @RequirePermission('supply.request', 'supply.review', 'supply.approve', 'supply.issue', 'supply.receive')
  @Get('requests/:id')
  get(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.supply.get(actor(a), id);
  }

  @RequirePermission('supply.request')
  @Post('requests')
  create(@CurrentAdmin() a: AdminContext, @Body() dto: RequestDto) {
    return this.supply.create(actor(a), dto);
  }

  @RequirePermission('supply.request')
  @Put('requests/:id')
  update(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DraftDto) {
    return this.supply.updateDraft(actor(a), id, dto);
  }

  @RequirePermission('supply.request')
  @Post('requests/:id/submit')
  submit(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.supply.submit(actor(a), id);
  }

  @RequirePermission('supply.request')
  @Post('requests/:id/cancel')
  cancel(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.supply.cancel(actor(a), id);
  }

  @RequirePermission('supply.review')
  @Post('requests/:id/review')
  review(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewDto) {
    return this.supply.review(actor(a), id, dto);
  }

  @RequirePermission('supply.approve')
  @Post('requests/:id/approve')
  approve(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewDto) {
    return this.supply.approve(actor(a), id, dto);
  }

  @RequirePermission('supply.review', 'supply.approve', 'supply.issue')
  @Post('requests/:id/reject')
  reject(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto) {
    return this.supply.reject(actor(a), id, dto.reason);
  }

  @RequirePermission('supply.issue')
  @Post('requests/:id/issue')
  issue(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: IssueDto) {
    return this.supply.issue(actor(a), id, dto);
  }

  @RequirePermission('supply.receive')
  @Post('requests/:id/receive')
  receive(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReceiveDto) {
    return this.supply.receive(actor(a), id, dto);
  }
}

