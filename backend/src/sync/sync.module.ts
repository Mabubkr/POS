import { Module } from '@nestjs/common';
import { DeviceAuthGuard } from '../auth/device-auth.guard';
import { SyncController } from './sync.controller';
import { SyncService } from './sync.service';
import { SyncRejectionsController } from './rejections.controller';
import { OrderPostService } from './order-post.service';

@Module({
  controllers: [SyncController, SyncRejectionsController],
  providers: [SyncService, OrderPostService, DeviceAuthGuard],
  exports: [OrderPostService],
})
export class SyncModule {}
