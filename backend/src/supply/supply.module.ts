import { Module } from '@nestjs/common';
import { SupplyController } from './supply.controller';
import { SupplyDeviceController } from './supply-device.controller';
import { SupplyService } from './supply.service';
import { PurchaseOrdersService } from './purchase-orders.service';

@Module({
  controllers: [SupplyController, SupplyDeviceController],
  providers: [SupplyService, PurchaseOrdersService],
  exports: [SupplyService],
})
export class SupplyModule {}
