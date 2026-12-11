import { arDays } from '../../lib/arabic';

export interface Health {
  status: 'ok' | 'warn' | 'down';
  warnings: string[];
  server: { uptimeS: number; node: string; env: string; memoryMb: number; heapMb: number; commit: string | null; host: string | null; migration: string | null };
  db: { ok: boolean; ms: number | null; sizeMb: number | null; version: string | null };
  backup: { last: { at: string; bytes: number; rows: number; by: string } | null; ageDays: number | null; managed: boolean };
  companies: Record<string, number>;
  devices: { total: number; online: number; silent: number; pending: number; oldest: string | null };
  orders24: number;
  zatca: { pending: number; failed7: number };
  errors: Record<string, { open: number; hits: number }>;
}

export const uptime = (s: number) => (s < 3600 ? `${Math.round(s / 60)} دقيقة` : s < 86400 ? `${Math.round(s / 3600)} ساعة` : arDays(Math.round(s / 86400)));
export const kb = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} م.ب` : `${Math.round(b / 1024)} ك.ب`);
export const statusLabel = (s: Health['status']) => (s === 'ok' ? 'كل شيء يعمل' : s === 'warn' ? 'يعمل، مع ملاحظات' : 'قاعدة البيانات لا تستجيب');
