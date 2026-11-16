import { Module } from '@nestjs/common';
import { InsightsController } from './insights.controller';
import { InsightsService } from './insights.service';
import { InsightsWatchService } from './watch.service';

@Module({ controllers: [InsightsController], providers: [InsightsService, InsightsWatchService] })
export class InsightsModule {}
