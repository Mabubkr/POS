import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { CurrentDevice, DeviceAuthGuard, DeviceContext } from '../auth/device-auth.guard';
import { splitPush, SyncPushEnvelope } from './sync.dto';
import { SyncService } from './sync.service';

@Controller('sync')
@UseGuards(DeviceAuthGuard)
export class SyncController {
  constructor(private readonly sync: SyncService) {}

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
}
