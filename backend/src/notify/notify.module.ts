import { Global, Module } from '@nestjs/common';
import { FleetService } from '../supply/fleet.service';
import { NotificationsController, PasswordResetController } from './notify.controller';
import { NotifyService } from './notify.service';

/** الإشعارات: البريد والرسائل (عامة: تستخدمها الوحدات الأخرى) */
@Global()
@Module({
  controllers: [PasswordResetController, NotificationsController],
  providers: [NotifyService, FleetService],
  exports: [NotifyService],
})
export class NotifyModule {}
