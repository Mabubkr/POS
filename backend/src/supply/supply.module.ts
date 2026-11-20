import { Module } from '@nestjs/common';
import { SupplyController } from './supply.controller';
import { SupplyDeviceController } from './supply-device.controller';
import { SupplyService } from './supply.service';
import { PurchaseOrdersService } from './purchase-orders.service';
import { DriverController, TripsController } from './trips.controller';
import { TripsService } from './trips.service';

@Module({
  controllers: [SupplyController, SupplyDeviceController, TripsController, DriverController],
  providers: [SupplyService, PurchaseOrdersService, TripsService],
  exports: [SupplyService],
})
export class SupplyModule {}
