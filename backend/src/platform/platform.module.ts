import { Module } from '@nestjs/common';
import { PlatformBootstrap, PlatformController, PlatformGuard } from './platform.controller';

@Module({
  controllers: [PlatformController],
  providers: [PlatformGuard, PlatformBootstrap],
})
export class PlatformModule {}
