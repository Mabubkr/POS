import { Global, Module } from '@nestjs/common';
import { ZatcaController } from './zatca.controller';
import { ZatcaDeviceController } from './zatca-device.controller';
import { ZatcaService } from './zatca.service';

@Global()
@Module({
  controllers: [ZatcaController, ZatcaDeviceController],
  providers: [ZatcaService],
  exports: [ZatcaService],
})
export class ZatcaModule {}
