import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * حجم تجمّع الاتصالات: DB_POOL_SIZE، وإلا connection_limit في الرابط، وإلا 10.
 * الافتراضي في Prisma (أنوية×2+1) صغير على خادم بنواتين فتنتظر الطلبات بعضها.
 */
export function withPool(url: string | undefined, size = Number(process.env.DB_POOL_SIZE) || 0): string | undefined {
  if (!url) return url;
  const has = /[?&]connection_limit=\d+/.test(url);
  if (has && !size) return url;
  const n = size || 10;
  return has ? url.replace(/([?&]connection_limit=)\d+/, `$1${n}`) : `${url}${url.includes('?') ? '&' : '?'}connection_limit=${n}`;
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor() {
    const url = withPool(process.env.DATABASE_URL);
    super(url ? { datasources: { db: { url } } } : undefined);
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
