import { Module } from '@nestjs/common';
import { DeviceAuthGuard } from '../auth/device-auth.guard';
import { SyncController } from './sync.controller';
import { SyncService } from './sync.service';
import { SyncRejectionsController } from './rejections.controller';

@Module({
  controllers: [SyncController, SyncRejectionsController],
  providers: [SyncService, DeviceAuthGuard],
})
export class SyncModule {}
