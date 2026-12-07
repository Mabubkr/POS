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
import { unlinkActive } from '../org/device-unlink';

export interface DeviceContext {
  deviceId: string;
  branchId: string;
  companyId: string;
  /** المدير طلب فك ارتباط الجهاز من اللوحة (الطلب ساري) */
  unlinkRequested?: boolean;
}

/**
 * سبب رفض الجهاز (يقرأه الكاشير ليعرض تنبيه «الجهاز غير مربوط» ويسمح بإعادة الربط):
 * - DEVICE_MISSING: الطلب بلا معرّف أو رمز
 * - DEVICE_UNKNOWN: لا يوجد جهاز بهذا المعرّف (قاعدة بيانات جديدة، أو خادم آخر)
 * - DEVICE_DISABLED: الجهاز مُوقَف من لوحة التحكم، أو فرعه مُغلق
 * - DEVICE_UNLINKED: فُك ارتباطه من اللوحة بالرمز: الكاشير يمسح بيانات الفرع ويعود لشاشة الربط
 * - DEVICE_TOKEN_INVALID: الرمز لا يطابق (أُنشئ رمز جديد للجهاز من لوحة التحكم)
 */
export type DeviceRejectCode = 'DEVICE_MISSING' | 'DEVICE_UNKNOWN' | 'DEVICE_DISABLED' | 'DEVICE_UNLINKED' | 'DEVICE_TOKEN_INVALID';
const reject = (code: DeviceRejectCode, message: string) =>
  new UnauthorizedException({ statusCode: 401, error: 'Unauthorized', message, code });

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
      throw reject('DEVICE_MISSING', 'Missing device credentials');
    }

    // معرّف بصيغة غير UUID لا يطابق جهازًا (ويمنع خطأ خادم من القاعدة)
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(deviceId)) throw reject('DEVICE_UNKNOWN', 'Unknown device');
    const device = await this.prisma.device.findUnique({
      where: { id: deviceId },
      include: { branch: { include: { company: { select: { cashierMinBuild: true } } } } },
    });
    if (!device) throw reject('DEVICE_UNKNOWN', 'Unknown device');
    if (!device.apiTokenHash && device.unlinkedAt) throw reject('DEVICE_UNLINKED', 'Device unlinked');
    if (!device.apiTokenHash || !device.branch.isActive) throw reject('DEVICE_DISABLED', 'Device disabled');
    // الكاشير يستمر في البيع دون اتصال؛ المزامنة تتوقف حتى إعادة تفعيل المنشأة
    if (await companySuspended(this.prisma, device.branch.companyId)) {
      throw new ForbiddenException('حساب المنشأة موقوف — تواصل مع مزوّد النظام');
    }

    const given = Buffer.from(hashToken(token), 'hex');
    const stored = Buffer.from(device.apiTokenHash, 'hex');
    if (given.length !== stored.length || !timingSafeEqual(given, stored)) {
      throw reject('DEVICE_TOKEN_INVALID', 'Invalid device token');
    }

    req.device = {
      deviceId: device.id,
      branchId: device.branchId,
      companyId: device.branch.companyId,
      unlinkRequested: unlinkActive(device.unlinkRequestedAt),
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
