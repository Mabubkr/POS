import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { PlatformGuard } from '../platform.guard';
import { ResourcesService } from './resources.service';

const RANGES = ['1h', '24h', '7d', '30d'] as const;

/** موارد الخادم لفريق المنصة: رسوم الاستهلاك والتوصيات */
@Controller('platform/resources')
@UseGuards(PlatformGuard)
export class ResourcesController {
  constructor(private readonly resources: ResourcesService) {}

  @Get()
  get(@Query('range') range?: string) {
    return this.resources.report((RANGES as readonly string[]).includes(range ?? '') ? (range as (typeof RANGES)[number]) : '24h');
  }
}
