import { AuditModule } from './audit/audit.module';
import { NotifyModule } from './notify/notify.module';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { HealthController } from './health/health.controller';
import { SyncModule } from './sync/sync.module';
import { AdminModule } from './admin/admin.module';
import { ZatcaModule } from './zatca/zatca.module';
import { InventoryModule } from './inventory/inventory.module';
import { LoyaltyModule } from './loyalty/loyalty.module';
import { SupplyModule } from './supply/supply.module';
import { PlatformModule } from './platform/platform.module';
import { SupportModule } from './support/support.module';
import { DemoModule } from './demo/demo.module';
import { MenuQrModule } from './menu-qr/menu-qr.module';
import { DaysModule } from './days/days.module';
import { InsightsModule } from './insights/insights.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    AuditModule,
    ZatcaModule,
    InventoryModule,
    LoyaltyModule,
    SupplyModule,
    DaysModule,
    SyncModule,
    AdminModule,
    PlatformModule,
    SupportModule,
    DemoModule,
    MenuQrModule,
    InsightsModule,
    NotifyModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
