import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { CurrentDevice, DeviceAuthGuard, DeviceContext } from '../auth/device-auth.guard';
import { splitPush, SyncPushEnvelope } from './sync.dto';
import { SyncService } from './sync.service';
import { CartRemovalsService } from './cart-removals.service';

@Controller('sync')
@UseGuards(DeviceAuthGuard)
export class SyncController {
  constructor(private readonly sync: SyncService, private readonly removals: CartRemovalsService) {}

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
    return this.sync.push(device, dto, invalid);
  }

  /** أصناف حذفها الكاشير من طلب لم يُدفع (للرقابة). مستقل عن دفع الطلبات: لا يعطّل المبيعات إن فشل */
  @Post('cart-removals')
  @HttpCode(200)
  cartRemovals(@CurrentDevice() device: DeviceContext, @Body() body: unknown) {
    return this.removals.record(device, body);
  }
}
