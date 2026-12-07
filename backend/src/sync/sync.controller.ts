import { BadRequestException, Body, Controller, ConflictException, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { IsInt, Min } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { codeActive, hashUnlinkCode, newUnlinkCode, UNLINK_CODE_MS } from '../org/device-unlink';
import { CurrentDevice, DeviceAuthGuard, DeviceContext } from '../auth/device-auth.guard';
import { splitPush, SyncPushEnvelope } from './sync.dto';
import { SyncService } from './sync.service';
import { CartRemovalsService } from './cart-removals.service';

class UnlinkCodeDto {
  /** ما لم يُرفع بعد على الجهاز (طلبات وحركات نقد وورديات) */
  @IsInt() @Min(0) pending: number;
  /** الورديات المفتوحة على الجهاز */
  @IsInt() @Min(0) openShifts: number;
}

@Controller('sync')
@UseGuards(DeviceAuthGuard)
export class SyncController {
  constructor(private readonly sync: SyncService, private readonly removals: CartRemovalsService, private readonly prisma: PrismaService) {}

  /** الجهاز يسحب المنيو والطاولات والمستخدمين عند التشغيل ودوريًا */
  @Get('menu')
  menu(@CurrentDevice() device: DeviceContext) {
    return this.sync.getMenu(device);
  }

  /** الجهاز يدفع الورديات والطلبات المسجّلة محليًا */
  @Post('push')
  @HttpCode(200)
  push(@CurrentDevice() device: DeviceContext, @Body() body: SyncPushEnvelope) {
    // كل عنصر يُتحقق وحده: المخالف يُرفض وحده ولا يوقف مزامنة الجهاز
    const { dto, invalid } = splitPush(body);
    return this.sync.push(device, dto, invalid).then((r) => ({ ...r, unlinkRequested: !!device.unlinkRequested }));
  }

  /**
   * رمز فك الارتباط: يطلبه الكاشير بعد طلب المدير، حين لا وردية مفتوحة ولا شيء غير مرفوع.
   * يُعرض على الكاشير ويُكتب في اللوحة. كل طلب يُصدر رمزًا جديدًا (القديم يبطل).
   */
  @Post('unlink-code')
  @HttpCode(200)
  async unlinkCode(@CurrentDevice() device: DeviceContext, @Body() dto: UnlinkCodeDto) {
    if (!device.unlinkRequested) throw new BadRequestException('لا يوجد طلب فك ارتباط لهذا الجهاز');
    if (dto.pending > 0 || dto.openShifts > 0) throw new ConflictException('أغلق الوردية وارفع كل العمليات أولًا');
    const open = await this.prisma.shift.count({ where: { deviceId: device.deviceId, closedAt: null } });
    if (open > 0) throw new ConflictException('توجد وردية مفتوحة على هذا الجهاز لم يصل إغلاقها للخادم');
    const d = await this.prisma.device.findUniqueOrThrow({ where: { id: device.deviceId }, select: { pendingCount: true, unlinkCodeAt: true } });
    if (d.pendingCount > 0) throw new ConflictException('عمليات الجهاز لم تصل للخادم بعد');
    const code = newUnlinkCode();
    const at = new Date();
    await this.prisma.device.update({
      where: { id: device.deviceId },
      data: { unlinkCodeHash: hashUnlinkCode(device.deviceId, code), unlinkCodeAt: at, unlinkAttempts: 0 },
    });
    return { code, expiresAt: new Date(at.getTime() + UNLINK_CODE_MS).toISOString(), reused: codeActive(d.unlinkCodeAt) };
  }

  /** أصناف حذفها الكاشير من طلب لم يُدفع (للرقابة). مستقل عن دفع الطلبات: لا يعطّل المبيعات إن فشل */
  @Post('cart-removals')
  @HttpCode(200)
  cartRemovals(@CurrentDevice() device: DeviceContext, @Body() body: unknown) {
    return this.removals.record(device, body);
  }
}
