import { Global, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { BusinessDayService } from './business-day.service';
import { DaysController } from './days.controller';

@Global()
@Module({
  controllers: [DaysController],
  providers: [BusinessDayService],
  exports: [BusinessDayService],
})
export class DaysModule implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  constructor(private readonly days: BusinessDayService) {}

  /** كل 5 دقائق: إقفال أيام العمل المنتهية التي أُغلقت كل وردياتها */
  onModuleInit() {
    this.timer = setInterval(() => this.days.closeEligible().catch(() => undefined), 5 * 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
