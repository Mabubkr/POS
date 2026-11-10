import { Module } from '@nestjs/common';
import { MenuQrController } from './menu-qr.controller';

@Module({ controllers: [MenuQrController] })
export class MenuQrModule {}
