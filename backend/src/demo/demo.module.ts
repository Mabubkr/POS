import { Module } from '@nestjs/common';
import { DemoController, DemoSeeder } from './demo.controller';
import { PlatformGuard } from '../platform/platform.guard';

@Module({ controllers: [DemoController], providers: [DemoSeeder, PlatformGuard] })
export class DemoModule {}
