'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ErrorBox, ExportMenu, Modal } from '../Shell';
import { PMe, ago, fmtDate, papi, pput } from '../../lib/platform';

interface Msg {
  id: string; name: string; phone: string | null; email: string | null; company: string | null; topic: string; message: string;
  status: string; adminNotes: string | null; ownerAdminId: string | null; owner: string | null; repliedAt: string | null; source: string | null; createdAt: string;
}
const STATUS: Record<string, [string, string]> = { NEW: ['جديدة', 'b-warn'], REPLIED: ['تم الرد', 'b-ok'], CLOSED: ['مغلقة', 'b-wait'] };
export const TOPIC: Record<string, string> = { QUESTION: 'سؤال', QUOTE: 'طلب عرض سعر', SUPPORT: 'دعم', PARTNER: 'شراكة', OTHER: 'أخرى' };
const wa = (phone: string) => `https://wa.me/966${phone.replace(/^0/, '')}`;

/** صندوق وارد رسائل «تواصل معنا» القادمة من الصفحة التعريفية */
export default function Contact({ onChange }: { me: PMe; onChange: () => void }) {
  const [list, setList] = useState<Msg[]>([]);
  const [team, setTeam] = useState<{ id: string; name: string }[]>([]);
  const [filter, setFilter] = useState<'' | 'NEW' | 'REPLIED' | 'CLOSED'>('');
  const [open, setOpen] = useState<Msg | null>(null);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await papi<{ messages: Msg[]; team: { id: string; name: string }[] }>('/contact');
      setList(r.messages);
      setTeam(r.team);
      return r.messages;
    } catch (e) {
      setError((e as Error).message);
      return [];
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => list.filter((m) => !filter || m.status === filter), [list, filter]);
  const counts = useMemo(() => Object.fromEntries(Object.keys(STATUS).map((k) => [k, list.filter((m) => m.status === k).length])), [list]);

  async function update(m: Msg, body: object) {
    setBusy(true);
    setError(null);
    try {
      await pput(`/contact/${m.id}`, body);
      const fresh = await load();
      setOpen(fresh.find((x) => x.id === m.id) ?? null);
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <ErrorBox error={open ? null : error} />
      <div className="toolbar">
        <div className="seg">
          <button className={`btn small ${filter === '' ? 'on' : ''}`} onClick={() => setFilter('')}>الكل ({list.length})</button>
          {Object.entries(STATUS).map(([k, [l]]) => <button key={k} className={`btn small ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k as typeof filter)}>{l} ({counts[k] ?? 0})</button>)}
        </div>
        <div style={{ marginInlineStart: 'auto' }}><ExportMenu getRoot={() => document.querySelector<HTMLElement>('.contact-table')} title="رسائل التواصل" /></div>
      </div>

      <div className="card contact-table">
        <table>
          <thead><tr><th>المرسل</th><th>التواصل</th><th>الموضوع</th><th>الرسالة</th><th>الحالة</th><th>المسؤول</th><th>وصلت</th><th></th></tr></thead>
          <tbody>
            {shown.map((m) => (
              <tr key={m.id}>
                <td><button className="link-btn" onClick={() => { setOpen(m); setNotes(m.adminNotes ?? ''); }}><strong>{m.name}</strong></button>
                  {m.company && <div className="faint small">{m.company}</div>}</td>
                <td className="small">
                  {m.phone && <div dir="ltr" style={{ textAlign: 'start' }}><a href={wa(m.phone)} target="_blank" rel="noreferrer">{m.phone}</a></div>}
                  {m.email && <div dir="ltr" style={{ textAlign: 'start' }}><a href={`mailto:${m.email}`}>{m.email}</a></div>}
                </td>
                <td className="small">{TOPIC[m.topic] ?? m.topic}</td>
                <td className="small" style={{ maxWidth: 320 }}>{m.message.length > 90 ? `${m.message.slice(0, 90)}…` : m.message}</td>
                <td><span className={`badge ${STATUS[m.status]?.[1]}`}>{STATUS[m.status]?.[0] ?? m.status}</span></td>
                <td className="small">{m.owner ?? <span className="faint">—</span>}</td>
                <td className="small nowrap">{ago(m.createdAt)}</td>
                <td className="row-actions"><button className="btn small" onClick={() => { setOpen(m); setNotes(m.adminNotes ?? ''); }}>فتح</button></td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={8} className="empty">{list.length ? 'لا رسائل بهذه الحالة' : 'لا رسائل بعد — تصلك هنا رسائل نموذج «تواصل معنا» في الصفحة التعريفية'}</td></tr>}
          </tbody>
        </table>
      </div>

      {open && (
        <Modal size="wide" title={`رسالة من ${open.name}`} onClose={() => setOpen(null)}>
          <ErrorBox error={error} />
          <div className="row-2">
            <dl className="facts">
              <dt>الاسم</dt><dd>{open.name}</dd>
              {open.company && <><dt>المنشأة</dt><dd>{open.company}</dd></>}
              {open.phone && <><dt>الجوال</dt><dd dir="ltr" style={{ textAlign: 'start' }}><a href={wa(open.phone)} target="_blank" rel="noreferrer">{open.phone}</a> · <a href={`tel:${open.phone}`}>اتصال</a></dd></>}
              {open.email && <><dt>البريد</dt><dd dir="ltr" style={{ textAlign: 'start' }}><a href={`mailto:${open.email}`}>{open.email}</a></dd></>}
              <dt>الموضوع</dt><dd>{TOPIC[open.topic] ?? open.topic}</dd>
              <dt>وصلت</dt><dd>{fmtDate(open.createdAt)}{open.source ? ` · المصدر ${open.source}` : ''}</dd>
              <dt>تم الرد</dt><dd>{open.repliedAt ? fmtDate(open.repliedAt) : '—'}</dd>
            </dl>
            <div className="fields">
              <div className="quote"><span className="faint small">الرسالة</span><p style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }}>{open.message}</p></div>
              <label>الحالة
                <select value={open.status} disabled={busy} onChange={(e) => update(open, { status: e.target.value })}>
                  {Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              <label>المسؤول
                <select value={open.ownerAdminId ?? ''} disabled={busy} onChange={(e) => update(open, { ownerAdminId: e.target.value || null })}>
                  <option value="">بدون</option>
                  {team.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
              <label>ملاحظات داخلية<textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="ما تم الاتفاق عليه، الخطوة التالية…" /></label>
              <div className="row-actions">
                <button className="btn primary" disabled={busy || notes === (open.adminNotes ?? '')} onClick={() => update(open, { adminNotes: notes })}>حفظ الملاحظات</button>
                {open.status !== 'REPLIED' && <button className="btn" disabled={busy} onClick={() => update(open, { status: 'REPLIED' })}>تم الرد</button>}
                {open.status !== 'CLOSED' && <button className="btn" disabled={busy} onClick={() => update(open, { status: 'CLOSED' })}>إغلاق</button>}
              </div>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
