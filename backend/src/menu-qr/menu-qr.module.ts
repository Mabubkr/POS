import { Module } from '@nestjs/common';
import { MenuQrController } from './menu-qr.controller';
import { MenuDesignController } from './menu-design.controller';

@Module({ controllers: [MenuQrController, MenuDesignController] })
export class MenuQrModule {}
