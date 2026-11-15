import { Module } from '@nestjs/common';
import { SupportController } from './support.controller';
import { SupportAccessController } from './access.controller';
import { PlatformGuard } from '../platform/platform.guard';

@Module({ controllers: [SupportController, SupportAccessController], providers: [PlatformGuard] })
export class SupportModule {}
