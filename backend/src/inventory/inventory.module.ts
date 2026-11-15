import { Global, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InventoryController } from './inventory.controller';
import { ProductionService } from './production.service';
import { PurchasesService } from './purchases.service';
import { StockService } from './stock.service';

@Global()
@Module({
  controllers: [InventoryController],
  providers: [PurchasesService, StockService, ProductionService],
  exports: [StockService],
})
export class InventoryModule implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  constructor(private readonly stock: StockService) {}

  /** كل دقيقة: خصم مكونات الطلبات المدفوعة التي لم يُخصم مخزونها (تعثّر سابق) */
  onModuleInit() {
    this.timer = setInterval(() => this.stock.backfillConsumption().catch(() => undefined), 5 * 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
