import {
  ForbiddenException,
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'crypto';
import { companySuspended } from './admin-auth.guard';
import { PrismaService } from '../prisma/prisma.service';

export interface DeviceContext {
  deviceId: string;
  branchId: string;
  companyId: string;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * مصادقة جهاز الكاشير/KDS.
 * الترويسات المطلوبة:  x-device-id: <uuid>   و   Authorization: Bearer <token>
 * الفرع والشركة يُستخرجان من الجهاز المسجّل، ولا نثق بأي قيمة يرسلها العميل عنهما.
 */
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const deviceId = req.headers['x-device-id'];
    const auth: string | undefined = req.headers['authorization'];
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
    if (typeof deviceId !== 'string' || !token) {
      throw new UnauthorizedException('Missing device credentials');
    }

    const device = await this.prisma.device.findUnique({
      where: { id: deviceId },
      include: { branch: { include: { company: { select: { cashierMinBuild: true } } } } },
    });
    if (!device?.apiTokenHash || !device.branch.isActive) {
      throw new UnauthorizedException('Unknown device');
    }
    // الكاشير يستمر في البيع دون اتصال؛ المزامنة تتوقف حتى إعادة تفعيل المنشأة
    if (await companySuspended(this.prisma, device.branch.companyId)) {
      throw new ForbiddenException('حساب المنشأة موقوف — تواصل مع مزوّد النظام');
    }

    const given = Buffer.from(hashToken(token), 'hex');
    const stored = Buffer.from(device.apiTokenHash, 'hex');
    if (given.length !== stored.length || !timingSafeEqual(given, stored)) {
      throw new UnauthorizedException('Invalid device token');
    }

    req.device = {
      deviceId: device.id,
      branchId: device.branchId,
      companyId: device.branch.companyId,
    } satisfies DeviceContext;

    // نسخة التطبيق: تُسجَّل للجهاز، والخادم يخبر الكاشير بأقل نسخة مسموحة (يتوقف البيع في الأقدم، والرفع مستمر)
    const ver = parseVersion(req.headers['x-app-version']);
    const min = device.branch.company.cashierMinBuild;
    if (min) ctx.switchToHttp().getResponse().setHeader('x-min-app-build', String(min));
    await this.prisma.device.update({
      where: { id: device.id },
      data: { lastSeenAt: new Date(), ...(ver ? { appVersion: ver.version, appBuild: ver.build } : {}) },
    });
    return true;
  }
}

/** «1.2.0+15» ← النسخة كاملة ورقم البناء؛ أي صيغة أخرى تُتجاهل */
export function parseVersion(v: unknown): { version: string; build: number } | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{1,4}\.\d{1,4}\.\d{1,4})\+(\d{1,9})$/.exec(v.trim());
  return m ? { version: m[0], build: Number(m[2]) } : null;
}

export const CurrentDevice = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): DeviceContext =>
    ctx.switchToHttp().getRequest().device,
);
