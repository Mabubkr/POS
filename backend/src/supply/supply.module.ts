import { Module } from '@nestjs/common';
import { SupplyController } from './supply.controller';
import { SupplyDeviceController } from './supply-device.controller';
import { SupplyService } from './supply.service';

@Module({
  controllers: [SupplyController, SupplyDeviceController],
  providers: [SupplyService],
  exports: [SupplyService],
})
export class SupplyModule {}
