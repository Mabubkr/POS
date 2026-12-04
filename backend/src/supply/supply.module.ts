import { Module } from '@nestjs/common';
import { SupplyController } from './supply.controller';
import { SupplyDeviceController } from './supply-device.controller';
import { SupplyService } from './supply.service';
import { PurchaseOrdersService } from './purchase-orders.service';
import { DriverController, TripsController } from './trips.controller';
import { TripsService } from './trips.service';
import { FleetService } from './fleet.service';
import { PettyService } from './petty.service';
import { CreditNotesService } from './credit-notes';
import { DeviceReasonsController, ReasonsController } from '../org/reasons.controller';

@Module({
  controllers: [SupplyController, SupplyDeviceController, TripsController, DriverController, ReasonsController, DeviceReasonsController],
  providers: [SupplyService, PurchaseOrdersService, TripsService, FleetService, PettyService, CreditNotesService],
  exports: [FleetService, SupplyService],
})
export class SupplyModule {}
