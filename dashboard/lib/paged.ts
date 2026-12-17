'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

/**
 * قوائم المستندات الطويلة (مئات الفروع): فترة بالتاريخ وفرع، وتحميل على دفعات «عرض المزيد»
 * بدل جلب آخر 300 فقط، حتى لا يختفي القديم من الشاشة.
 */
export interface Win { from: string; to: string; branchId: string }
export const PAGE = 100;

/** التاريخ بتوقيت الرياض (كما تُؤرَّخ المستندات: today() في lib/inventory) لا بتوقيت جهاز المستخدم،
 *  وإلا اختفى مستند اليوم من القائمة على جهاز بتوقيت آخر في الساعات الأولى من اليوم */
const riyadhDay = (ms: number) => new Date(ms + 3 * 3600_000).toISOString().slice(0, 10);
export function lastDays(days: number): Win {
  const now = Date.now();
  return { from: riyadhDay(now - (days - 1) * 86400_000), to: riyadhDay(now), branchId: '' };
}

export function withWin(path: string, w: Partial<Win> | null, offset: number, limit = PAGE) {
  const p = new URLSearchParams();
  if (w?.from) p.set('from', w.from);
  if (w?.to) p.set('to', w.to);
  if (w?.branchId) p.set('branchId', w.branchId);
  p.set('offset', String(offset));
  p.set('limit', String(limit));
  return `${path}${path.includes('?') ? '&' : '?'}${p}`;
}

/** قائمة بصفحات: تعيد التحميل عند تغيّر المسار أو النافذة، و«المزيد» يضيف الصفحة التالية */
export function usePaged<T>(path: string | null, w: Partial<Win> | null) {
  const [rows, setRows] = useState<T[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = path ? withWin(path, w, 0) : null;
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (!path) return;
    const my = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const r = await api<T[]>(withWin(path, w, 0));
      if (my !== seq.current) return;
      setRows(r);
      setHasMore(r.length >= PAGE);
    } catch (e) {
      if (my === seq.current) setError((e as Error).message);
    } finally {
      if (my === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => { reload(); }, [reload]);

  const more = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try {
      const r = await api<T[]>(withWin(path, w, rows.length));
      setRows((x) => [...x, ...r]);
      setHasMore(r.length >= PAGE);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, rows.length]);

  return { rows, setRows, hasMore, loading, error, reload, more };
}
