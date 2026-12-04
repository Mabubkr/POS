import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Notification, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { exclusive } from '../prisma/job-lease';
import { normalizePermissions } from '../auth/permissions';
import { scopeOf } from '../auth/scope';
import { FleetService } from '../supply/fleet.service';
import { Channel, sendEmail, sendSms } from './providers';

type Db = PrismaService | Prisma.TransactionClient;
const DAY_MS = 86400_000;
const BACKOFF = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000];
/** رابط لوحة التحكم في الرسائل (رابط السائق، إعادة تعيين كلمة المرور) */
export const appUrl = () => (process.env.APP_URL ?? process.env.PUBLIC_URL ?? '').replace(/\/+$/, '');

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** رسالة بريد عربية بسيطة: نص + نسخة HTML من اليمين لليسار */
export function emailHtml(title: string, lines: string[], link?: { url: string; label: string }) {
  return `<!doctype html><html dir="rtl" lang="ar"><body style="font-family:Tahoma,Arial,sans-serif;background:#f6f7f9;padding:24px">
<div style="max-width:560px;margin:auto;background:#fff;border-radius:10px;padding:24px;color:#1f2937">
<h2 style="margin-top:0;color:#0f766e">${esc(title)}</h2>
${lines.map((l) => `<p style="margin:6px 0;line-height:1.7">${esc(l)}</p>`).join('\n')}
${link ? `<p style="margin-top:20px"><a href="${esc(link.url)}" style="background:#0f766e;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${esc(link.label)}</a></p>` : ''}
</div></body></html>`;
}

/**
 * الإشعارات: صندوق إرسال في قاعدة البيانات يُرسل في الخلفية مع إعادة المحاولة (لا يتعطل عمل المستخدم
 * إن تأخر المزوّد)، والملخص اليومي صباحًا لكل مستخدم بما ينتظره حسب صلاحياته ونطاقه.
 */
@Injectable()
export class NotifyService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Notify');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly fleet: FleetService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.NOTIFY_DISABLED) return;
    this.timer = setInterval(() => {
      exclusive(this.prisma, 'notify.drain', 60_000, () => this.drain()).catch((e) => this.log.warn((e as Error).message));
      exclusive(this.prisma, 'notify.digest', 10 * 60_000, () => this.digests()).catch((e) => this.log.warn((e as Error).message));
    }, 30_000);
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /** يُضاف للصندوق (داخل معاملة العمل إن وُجدت) ويُرسل لاحقًا */
  enqueue(db: Db, n: { companyId?: string | null; userId?: string | null; channel: Channel; to: string; subject?: string; body: string; html?: string; kind: string }) {
    return db.notification.create({
      data: { companyId: n.companyId ?? null, userId: n.userId ?? null, channel: n.channel, to: n.to, subject: n.subject ?? null, body: n.body, html: n.html ?? null, kind: n.kind },
    });
  }

  /** إرسال المستحق: 50 في كل دورة، والفاشل يُعاد بتأخير متزايد ثم يُترك */
  // دورات متزامنة آمنة: كل رسالة تُستلم ذريًا قبل إرسالها، فلا تُرسل مرتين
  async drain(max = 50) {
    const due = await this.prisma.notification.findMany({ where: { status: 'PENDING', nextAttemptAt: { lte: new Date() } }, orderBy: { createdAt: 'asc' }, take: max });
    let n = 0;
    for (const x of due) if (await this.deliver(x)) n++;
    return n;
  }

  /**
   * إرسال رسالة بعينها الآن (رابط الاستعادة، رسالة التجربة، رابط السائق): لا تنتظر دورها خلف رسائل أقدم في الصندوق.
   * إن تعذّر تبقى في الصندوق وتُعاد كالمعتاد.
   */
  async sendNow(id: string) {
    const x = await this.prisma.notification.findUnique({ where: { id } });
    if (x && x.status === 'PENDING') await this.deliver(x);
  }

  private async deliver(x: Notification) {
    const claimed = await this.prisma.notification.updateMany({
      where: { id: x.id, status: 'PENDING', attempts: x.attempts, nextAttemptAt: x.nextAttemptAt },
      data: { nextAttemptAt: new Date(Date.now() + 5 * 60_000) },
    });
    if (!claimed.count) return false;
    const r = x.channel === 'EMAIL' ? await sendEmail(x.to, x.subject ?? '', x.body, x.html ?? emailHtml(x.subject ?? '', x.body.split('\n'))) : await sendSms(x.to, x.body);
    const attempts = x.attempts + 1;
    const done = r.ok || attempts > BACKOFF.length;
    // رمز الاستعادة لا يبقى مقروءًا في قاعدة البيانات بعد الإرسال
    const scrub = done && x.kind === 'PASSWORD_RESET' ? { body: x.body.replace(/\?t=[\w-]+/g, '?t=…'), html: null } : {};
    await this.prisma.notification.update({
      where: { id: x.id },
      data: { ...scrub, ...(r.ok
        ? { status: r.skipped ? 'LOGGED' : 'SENT', sentAt: new Date(), attempts, lastError: null }
        : attempts > BACKOFF.length
          ? { status: 'FAILED', attempts, lastError: r.error ?? null }
          : { attempts, lastError: r.error ?? null, nextAttemptAt: new Date(Date.now() + BACKOFF[attempts - 1]) }) },
    });
    return true;
  }

  /** الملخص اليومي: بعد السابعة صباحًا بتوقيت المنشأة، مرة في اليوم */
  async digests(now = new Date(), force = false) {
    const riyadh = new Date(now.getTime() + 3 * 3600_000);
    const today = new Date(Date.UTC(riyadh.getUTCFullYear(), riyadh.getUTCMonth(), riyadh.getUTCDate()));
    if (!force && riyadh.getUTCHours() < 7) return 0;
    const companies = await this.prisma.company.findMany({
      where: { notifyDigest: true, status: 'ACTIVE', OR: [{ digestSentOn: null }, { digestSentOn: { lt: today } }] },
      select: { id: true, name: true },
      take: 200,
    });
    let sent = 0;
    for (const c of companies) {
      // يُعلَّم أولًا: لو تعثّر الإرسال لا يتكرر الملخص لكل المستخدمين
      const claimed = await this.prisma.company.updateMany({ where: { id: c.id, OR: [{ digestSentOn: null }, { digestSentOn: { lt: today } }] }, data: { digestSentOn: today } });
      if (!claimed.count) continue;
      sent += await this.companyDigest(c.id, c.name);
    }
    return sent;
  }

  async companyDigest(companyId: string, companyName: string) {
    const users = await this.prisma.user.findMany({
      where: { companyId, isActive: true, isSystem: false, email: { not: null }, passwordHash: { not: null } },
      select: { id: true, name: true, email: true, role: { select: { permissions: true } } },
    });
    let n = 0;
    for (const u of users) {
      const lines = await this.digestLines(companyId, u.id, normalizePermissions(u.role.permissions), u.role.permissions.includes('*'));
      if (!lines.length) continue;
      const title = `ملخص اليوم — ${companyName}`;
      const url = appUrl();
      await this.enqueue(this.prisma, {
        companyId, userId: u.id, channel: 'EMAIL', to: u.email!, kind: 'DIGEST', subject: title,
        body: [`مرحبًا ${u.name}، هذا ما ينتظرك اليوم:`, ...lines.map((l) => `• ${l}`)].join('\n'),
        html: emailHtml(title, [`مرحبًا ${u.name}، هذا ما ينتظرك اليوم:`, ...lines.map((l) => `• ${l}`)], url ? { url, label: 'فتح لوحة التحكم' } : undefined),
      });
      n++;
    }
    return n;
  }

  /** ما ينتظر المستخدم حسب صلاحياته ونطاق فروعه */
  async digestLines(companyId: string, userId: string, perms: string[], all: boolean) {
    const can = (p: string) => all || perms.includes(p);
    const sc = await scopeOf(this.prisma, userId);
    const b = sc.branchIds;
    const fr = sc.franchiseeId ?? null;
    const reqWhere = (status: Prisma.SupplyRequestWhereInput['status'], side: 'branch' | 'source' | 'any'): Prisma.SupplyRequestWhereInput => ({
      companyId, status, ...(fr ? { franchiseeId: fr } : {}),
      ...(b ? side === 'branch' ? { branchId: { in: b } } : side === 'source' ? { sourceId: { in: b } } : { OR: [{ branchId: { in: b } }, { sourceId: { in: b } }] } : {}),
    });
    const lines: string[] = [];
    const add = (count: number, text: string) => { if (count) lines.push(`${count} ${text}`); };
    if (can('supply.review') && !fr) add(await this.prisma.supplyRequest.count({ where: reqWhere('SUBMITTED', 'any') }), 'طلب توريد بانتظار المراجعة والتسعير');
    if (can('supply.approve') && !fr) {
      add(await this.prisma.supplyRequest.count({ where: reqWhere('REVIEWED', 'any') }), 'طلب توريد بانتظار الاعتماد');
      add(await this.prisma.supplyCreditNote.count({ where: { companyId, status: 'PENDING', ...(b ? { request: { OR: [{ branchId: { in: b } }, { sourceId: { in: b } }] } } : {}) } }), 'إشعار دائن بانتظار الاعتماد');
    }
    if (can('supply.issue') && !fr) add(await this.prisma.supplyRequest.count({ where: reqWhere('APPROVED', 'source') }), 'طلب توريد بانتظار الصرف من المستودع');
    if (can('supply.receive')) add(await this.prisma.supplyRequest.count({ where: reqWhere('ISSUED', 'branch') }), 'توريد بالطريق بانتظار استلام الفرع');
    if (can('fleet.manage') || can('supply.settings')) {
      const al = (await this.fleet.alerts({ companyId, branchIds: b, franchiseeId: sc.franchiseeId }, 7)).filter((a) => a.level === 'expired' || (a.daysLeft ?? 99) <= 7);
      add(al.filter((a) => a.level === 'expired').length, 'وثيقة سيارة أو سائق منتهية (تمنع الخروج)');
      add(al.filter((a) => a.level === 'soon').length, 'وثيقة سيارة أو سائق تنتهي خلال أسبوع');
    }
    if (can('zatca.manage') || can('zatca.view')) {
      add(await this.prisma.zatcaDocument.count({ where: { companyId, status: { in: ['REJECTED', 'FAILED'] }, ...(b ? { branchId: { in: b } } : {}) } }), 'مستند مرفوض أو متعذّر في الفوترة الإلكترونية');
    }
    return lines;
  }

  static since(days: number) { return new Date(Date.now() - days * DAY_MS); }
}
