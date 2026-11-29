import { Global, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InventoryController } from './inventory.controller';
import { ProductionService } from './production.service';
import { PurchasesService } from './purchases.service';
import { StockService } from './stock.service';
import { StockReportsService } from './stock-reports.service';
import { PrismaService } from '../prisma/prisma.service';
import { exclusive } from '../prisma/job-lease';

@Global()
@Module({
  controllers: [InventoryController],
  providers: [PurchasesService, StockService, ProductionService, StockReportsService],
  exports: [StockService, PurchasesService],
})
export class InventoryModule implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  constructor(private readonly stock: StockService, private readonly prisma: PrismaService) {}

  /** كل دقيقة: خصم مكونات الطلبات المدفوعة التي لم يُخصم مخزونها (تعثّر سابق) */
  onModuleInit() {
    this.timer = setInterval(() => exclusive(this.prisma, 'inventory.backfill', 4 * 60_000, () => this.stock.backfillConsumption()).catch(() => undefined), 5 * 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
