import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { HealthController } from './health/health.controller';
import { SyncModule } from './sync/sync.module';
import { AdminModule } from './admin/admin.module';
import { ZatcaModule } from './zatca/zatca.module';
import { InventoryModule } from './inventory/inventory.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    ZatcaModule,
    InventoryModule,
    SyncModule,
    AdminModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
