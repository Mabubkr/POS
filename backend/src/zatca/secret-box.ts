import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

/**
 * تشفير الأسرار المخزّنة في قاعدة البيانات (المفتاح الخاص للجهاز، أسرار ZATCA) بـ AES-256-GCM.
 * مفتاح التشفير من متغير البيئة DATA_KEY — يجب تغييره قبل الإنتاج والاحتفاظ بنسخة منه،
 * فبدونه لا يمكن فك المفاتيح ويجب إعادة ربط الأجهزة.
 */
const key = () => createHash('sha256').update(process.env.DATA_KEY || 'dev-only-data-key-change-me').digest();

export function seal(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

export function open(sealed: string): string {
  const [v, iv, tag, data] = sealed.split(':');
  if (v !== 'v1') throw new Error('صيغة تشفير غير معروفة');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}
