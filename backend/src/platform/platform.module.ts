import { Module } from '@nestjs/common';
import { DeviceAuthGuard } from '../auth/device-auth.guard';
import { PlatformBootstrap, PlatformController } from './platform.controller';
import { PlatformGuard } from './platform.guard';
import { OpsController } from './ops.controller';
import { ResourcesController } from './resources/resources.controller';
import { ResourcesService } from './resources/resources.service';
import { PlansBootstrap, PlansController } from './plans.controller';
import { CompanyDataController, DemoPurgeJob } from './company-data.controller';
import { CompanyFeaturesController } from './features.controller';

@Module({
  controllers: [PlatformController, OpsController, ResourcesController, PlansController, CompanyDataController, CompanyFeaturesController],
  providers: [ResourcesService, PlatformGuard, PlatformBootstrap, PlansBootstrap, DeviceAuthGuard, DemoPurgeJob],
})
export class PlatformModule {}
