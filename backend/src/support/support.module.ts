import { Module } from '@nestjs/common';
import { SupportController } from './support.controller';
import { PlatformGuard } from '../platform/platform.guard';

@Module({ controllers: [SupportController], providers: [PlatformGuard] })
export class SupportModule {}
