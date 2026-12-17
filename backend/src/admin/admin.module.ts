import { Module } from '@nestjs/common';
import { AdminBootstrap, AuthController } from '../auth/auth.controller';
import { MenuAdminController } from './menu.controller';
import { RetailAdminController } from './retail.controller';
import { OrgAdminController } from './org.controller';
import { ReportsController } from './reports.controller';
import { ReportCenterController } from '../reports/reports.controller';
import { FranchiseFeesController } from '../franchise/fees.controller';
import { ImportController } from './import.controller';
import { PeriodsController } from './periods.controller';
import { SyncChecksController } from './sync-checks.controller';
import { ChannelsController } from './channels.controller';
import { PromotionsController } from './promotions.controller';
import { StructureController } from './structure.controller';
import { TendersController } from './tenders.controller';

@Module({
  controllers: [AuthController, MenuAdminController, RetailAdminController, OrgAdminController, ReportsController, ImportController, PeriodsController, SyncChecksController, ChannelsController, PromotionsController, StructureController, TendersController, ReportCenterController, FranchiseFeesController],
  providers: [AdminBootstrap],
})
export class AdminModule {}
