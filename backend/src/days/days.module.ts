import { Global, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { BusinessDayService } from './business-day.service';
import { DaysController } from './days.controller';
import { PrismaService } from '../prisma/prisma.service';
import { exclusive } from '../prisma/job-lease';
import { applyDueTransfers } from '../org/ownership';
import { rollupPending } from '../reports/rollup';

@Global()
@Module({
  controllers: [DaysController],
  providers: [BusinessDayService],
  exports: [BusinessDayService],
})
export class DaysModule implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  constructor(private readonly days: BusinessDayService, private readonly prisma: PrismaService) {}

  /** كل 5 دقائق: إقفال أيام العمل المنتهية التي أُغلقت كل وردياتها، وتطبيق نقل ملكية فروع حلّ تاريخه */
  onModuleInit() {
    this.timer = setInterval(() => {
      // نسخة خادم واحدة فقط تُقفل الأيام وتنقل الملكية وتجمّع
      exclusive(this.prisma, 'days', 4 * 60_000, async () => {
        await this.days.closeEligible().catch(() => undefined);
        await applyDueTransfers(this.prisma).catch(() => undefined);
        // تجميع الأيام المقفلة التي لم تُجمَّع (بيانات قبل هذه الميزة، أو فشل سابق)
        await rollupPending(this.prisma).catch(() => undefined);
      }).catch(() => undefined);
    }, 5 * 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
