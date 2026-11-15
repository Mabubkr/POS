import { Module } from '@nestjs/common';
import { DemoController, DemoSeeder } from './demo.controller';
import { ContactController } from './contact.controller';
import { PlatformGuard } from '../platform/platform.guard';

@Module({ controllers: [DemoController, ContactController], providers: [DemoSeeder, PlatformGuard] })
export class DemoModule {}
