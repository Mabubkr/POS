/**
 * مزوّدو الإرسال (بلا مكتبات إضافية: طلبات HTTP مباشرة). يُضبطون من متغيرات بيئة الخادم:
 *
 *   EMAIL_PROVIDER = resend | sendgrid             (بلا EMAIL_API_KEY: يُسجَّل في صندوق الإرسال ولا يُرسل)
 *   EMAIL_API_KEY, EMAIL_FROM (مثل: "زمام <no-reply@example.com>")
 *   SMS_PROVIDER   = unifonic | taqnyat | msegat    (بلا SMS_API_KEY: يُسجَّل ولا يُرسل)
 *   SMS_API_KEY, SMS_SENDER (اسم المرسل المعتمد)، SMS_USER (مسجات فقط)
 *   EMAIL_API_URL / SMS_API_URL: لتغيير عنوان المزوّد (للاختبار أو بوابة وسيطة)
 */

export type Channel = 'EMAIL' | 'SMS';
export interface Sent { ok: boolean; skipped?: boolean; error?: string }

const env = (k: string) => process.env[k]?.trim() || '';
export const emailProvider = () => (env('EMAIL_API_KEY') ? env('EMAIL_PROVIDER') || 'resend' : 'log');
export const smsProvider = () => (env('SMS_API_KEY') ? env('SMS_PROVIDER') || 'unifonic' : 'log');

async function post(url: string, body: unknown, headers: Record<string, string>, form = false): Promise<Sent> {
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', ...headers },
      body: form ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (r.ok) return { ok: true };
    return { ok: false, error: `${r.status} ${(await r.text()).slice(0, 200)}` };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

function parseFrom(from: string) {
  const m = /^(.*)<(.+)>$/.exec(from);
  return m ? { email: m[2].trim(), name: m[1].trim().replace(/^"|"$/g, '') } : { email: from };
}

export async function sendEmail(to: string, subject: string, text: string, html: string): Promise<Sent> {
  const p = emailProvider();
  const from = env('EMAIL_FROM') || 'no-reply@localhost';
  if (p === 'log') return { ok: true, skipped: true };
  if (p === 'resend') {
    return post(env('EMAIL_API_URL') || 'https://api.resend.com/emails', { from, to: [to], subject, text, html }, { authorization: `Bearer ${env('EMAIL_API_KEY')}` });
  }
  if (p === 'sendgrid') {
    return post(env('EMAIL_API_URL') || 'https://api.sendgrid.com/v3/mail/send', {
      personalizations: [{ to: [{ email: to }] }], from: parseFrom(from), subject,
      content: [{ type: 'text/plain', value: text }, { type: 'text/html', value: html }],
    }, { authorization: `Bearer ${env('EMAIL_API_KEY')}` });
  }
  return { ok: false, error: `مزوّد بريد غير معروف: ${p}` };
}

/** جوال سعودي بصيغة دولية بلا +: 0551234567 → 966551234567 */
export function intlPhone(p: string) {
  const d = p.replace(/\D/g, '');
  if (/^05\d{8}$/.test(d)) return `966${d.slice(1)}`;
  if (/^5\d{8}$/.test(d)) return `966${d}`;
  if (/^00\d+/.test(d)) return d.slice(2);
  return d;
}

export async function sendSms(to: string, text: string): Promise<Sent> {
  const p = smsProvider();
  const num = intlPhone(to);
  if (!/^\d{9,15}$/.test(num)) return { ok: false, error: 'رقم جوال غير صحيح' };
  if (p === 'log') return { ok: true, skipped: true };
  const key = env('SMS_API_KEY'), sender = env('SMS_SENDER');
  if (p === 'unifonic') {
    return post(env('SMS_API_URL') || 'https://el.cloud.unifonic.com/rest/SMS/messages', { AppSid: key, SenderID: sender, Recipient: num, Body: text }, {}, true);
  }
  if (p === 'taqnyat') {
    return post(env('SMS_API_URL') || 'https://api.taqnyat.sa/v1/messages', { recipients: [num], body: text, sender }, { authorization: `Bearer ${key}` });
  }
  if (p === 'msegat') {
    return post(env('SMS_API_URL') || 'https://www.msegat.com/gw/sendsms.php', { userName: env('SMS_USER'), apiKey: key, numbers: num, userSender: sender, msg: text, msgEncoding: 'UTF8' }, {});
  }
  return { ok: false, error: `مزوّد رسائل غير معروف: ${p}` };
}
