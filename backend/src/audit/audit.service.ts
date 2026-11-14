import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Change } from './audit.registry';

export interface AuditEntry {
  companyId: string;
  userId?: string | null;
  userName?: string | null;
  action: string;
  label: string;
  entity?: string | null;
  entityId?: string | null;
  entityName?: string | null;
  changes?: Change[] | null;
  meta?: unknown;
  ip?: string | null;
}

@Injectable()
export class AuditService {
  private readonly log = new Logger('Audit');
  constructor(private readonly prisma: PrismaService) {}

  /** تسجيل حدث. لا يُفشل العملية الأصلية أبدًا. */
  async record(e: AuditEntry) {
    try {
      let userName = e.userName ?? null;
      if (!userName && e.userId) userName = (await this.prisma.user.findUnique({ where: { id: e.userId }, select: { name: true } }))?.name ?? null;
      await this.prisma.auditLog.create({
        data: {
          companyId: e.companyId, userId: e.userId ?? null, userName, action: e.action, label: e.label,
          entity: e.entity ?? null, entityId: e.entityId ?? null, entityName: e.entityName?.slice(0, 200) ?? null,
          changes: e.changes?.length ? (e.changes as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          meta: e.meta == null ? Prisma.DbNull : (clean(e.meta) as Prisma.InputJsonValue),
          ip: e.ip ?? null,
        },
      });
    } catch (err) {
      this.log.warn(`audit write failed: ${(err as Error).message}`);
    }
  }
}

/** يُزيل الحقول السرية من البيانات المحفوظة مع الحدث ويختصر النصوص الطويلة */
function clean(v: unknown, depth = 0): unknown {
  if (depth > 4) return '…';
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => clean(x, depth + 1));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>)
      .filter(([k]) => !/hash|password|secret|token|pin$|key$/i.test(k))
      .map(([k, x]) => [k, clean(x, depth + 1)]));
  }
  return typeof v === 'string' && v.length > 300 ? `${v.slice(0, 300)}…` : v;
}
