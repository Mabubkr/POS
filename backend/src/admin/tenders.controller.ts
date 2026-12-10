import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { PaymentMethod } from '@prisma/client';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { ensureTenders } from '../org/tenders';

class TenderDto {
  @Matches(/^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/, { message: 'الكود حروف إنجليزية وأرقام، حتى 20 خانة (مثل MADA)' }) code: string;
  @IsString() @MinLength(1) @MaxLength(30) name: string;
  @IsOptional() @IsString() nameEn?: string;
  @IsEnum(PaymentMethod) kind: PaymentMethod;
  @IsOptional() @IsString() glAccount?: string;
  @IsOptional() @IsBoolean() requiresRef?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() sortOrder?: number;
}

/** طرق الدفع بأكوادها. لا حذف: الطريقة المستخدمة في طلبات تُوقف فقط. */
@Controller('admin/tenders')
@UseGuards(AdminAuthGuard)
export class TendersController {
  constructor(private readonly prisma: PrismaService) {}

  @RequirePermission() // تحتاجها التقارير
  @Get()
  async list(@CurrentAdmin() a: AdminContext) {
    await ensureTenders(this.prisma, a.companyId);
    const list = await this.prisma.tender.findMany({
      where: { companyId: a.companyId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { payments: true } } },
    });
    return list.map(({ _count, ...t }) => ({ ...t, used: _count.payments > 0 }));
  }

  @RequirePermission('org.settings')
  @Post()
  async create(@CurrentAdmin() a: AdminContext, @Body() dto: TenderDto) {
    const code = dto.code.toUpperCase();
    if (await this.prisma.tender.count({ where: { companyId: a.companyId, code } })) throw new BadRequestException(`الكود ${code} مستخدم`);
    return this.prisma.tender.create({ data: { ...this.data(dto), code, companyId: a.companyId } });
  }

  @RequirePermission('org.settings')
  @Put(':id')
  async update(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TenderDto) {
    const t = await this.prisma.tender.findFirst({ where: { id, companyId: a.companyId } });
    if (!t) throw new NotFoundException();
    if (dto.code.toUpperCase() !== t.code) throw new BadRequestException(`الكود ${t.code} ثابت لا يتغير`);
    // تغيير التصنيف يغيّر أثرها على الدرج والقيود، فيُمنع بعد الاستخدام
    if (dto.kind !== t.kind && (await this.prisma.payment.count({ where: { tenderId: id } }))) {
      throw new BadRequestException('لا يمكن تغيير تصنيف طريقة استُخدمت في طلبات؛ أوقفها وأنشئ طريقة جديدة');
    }
    if (dto.isActive === false && t.isActive) {
      const others = await this.prisma.tender.count({ where: { companyId: a.companyId, isActive: true, id: { not: id } } });
      if (!others) throw new BadRequestException('أبقِ طريقة دفع واحدة مفعّلة على الأقل');
    }
    return this.prisma.tender.update({ where: { id }, data: this.data(dto, t) });
  }

  /**
   * PUT استبدال كامل: الحقول الاختيارية غير المرسلة تعود للافتراضي (مغطّى في admin-tenders T5)،
   * عدا الحالة `isActive`: هي مفتاح تشغيل لا بيانات، فتبقى كما هي عند التعديل (لا يعاد تفعيل طريقة موقوفة بالخطأ).
   */
  private data(dto: TenderDto, cur?: { isActive: boolean }) {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('الاسم مطلوب');
    return {
      name, nameEn: dto.nameEn?.trim() || null, kind: dto.kind, glAccount: dto.glAccount?.trim() || null,
      requiresRef: dto.requiresRef ?? false, isActive: dto.isActive ?? cur?.isActive ?? true, sortOrder: dto.sortOrder ?? 0,
    };
  }
}
