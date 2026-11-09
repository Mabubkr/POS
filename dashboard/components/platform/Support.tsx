'use client';

import { useCallback, useEffect, useState } from 'react';
import { ErrorBox } from '../Shell';
import { PMe, ago, fmtDate, papi, ppost } from '../../lib/platform';
import { CATEGORY, PLATFORM_WAITING, PRIORITY, STATUS as BASE } from '../../lib/support';

const STATUS: Record<string, [string, string]> = { ...BASE, WAITING: [PLATFORM_WAITING, 'b-wait'] };

interface Ticket {
  id: string; number: number; companyId: string; company: string; plan: string | null; subject: string; category: string; priority: string;
  status: string; createdByName: string; assignee: string | null; assignedToId: string | null; needsUs: boolean;
  createdAt: string; updatedAt: string; _count: { messages: number };
}
interface Full extends Omit<Ticket, 'company'> {
  company: { id: string; name: string; status: string; isDemo: boolean; planRef: { name: string } | null } | null;
  context: Record<string, string> | null; rating: number | null;
  messages: { id: string; authorKind: string; authorName: string; body: string; internal: boolean; createdAt: string }[];
}

export default function Support({ onChange }: { me: PMe; onChange: () => void }) {
  const [list, setList] = useState<Ticket[]>([]);
  const [team, setTeam] = useState<{ id: string; name: string }[]>([]);
  const [status, setStatus] = useState<'active' | 'RESOLVED' | 'CLOSED' | 'all'>('active');
  const [mine, setMine] = useState(false);
  const [sel, setSel] = useState<Full | null>(null);
  const [reply, setReply] = useState('');
  const [internal, setInternal] = useState(false);
  const [after, setAfter] = useState('WAITING');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => papi<{ tickets: Ticket[]; team: { id: string; name: string }[] }>(`/support?status=${status}${mine ? '&mine=1' : ''}`)
    .then((r) => { setList(r.tickets); setTeam(r.team); }).catch((e) => setError(e.message)), [status, mine]);
  useEffect(() => { load(); }, [load]);

  const openTicket = async (id: string) => {
    setError(null);
    try { setSel(await papi<Full>(`/support/${id}`)); setReply(''); setInternal(false); setAfter('WAITING'); } catch (e) { setError((e as Error).message); }
  };

  async function act(fn: () => Promise<unknown>) {
    if (!sel) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      await Promise.all([openTicket(sel.id), load()]);
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const send = () => act(async () => {
    const asNote = internal || sel!.status === 'CLOSED';
    await ppost(`/support/${sel!.id}/reply`, { body: reply, internal: asNote, status: asNote ? undefined : after });
    setReply('');
  });
  const set = (body: object) => act(() => ppost(`/support/${sel!.id}/set`, body));

  return (
    <div className="support-split">
      <aside className="ticket-list">
        <div className="toolbar" style={{ marginBottom: 8 }}>
          <div className="seg">
            {([['active', 'مفتوحة'], ['RESOLVED', 'محلولة'], ['CLOSED', 'مغلقة'], ['all', 'الكل']] as const).map(([k, l]) => (
              <button key={k} className={`btn small ${status === k ? 'on' : ''}`} onClick={() => setStatus(k)}>{l}</button>
            ))}
          </div>
          <label className="check small"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> المسندة لي</label>
        </div>
        {list.map((t) => (
          <button key={t.id} className={`ticket-item ${sel?.id === t.id ? 'on' : ''} ${t.needsUs ? 'needs' : ''}`} onClick={() => openTicket(t.id)}>
            <div className="ti-top"><span className="faint small">#{t.number}</span> <span className={`badge ${STATUS[t.status]?.[1]}`}>{STATUS[t.status]?.[0]}</span>
              {t.priority !== 'NORMAL' && <span className={`badge ${PRIORITY[t.priority]?.[1]}`}>{PRIORITY[t.priority]?.[0]}</span>}</div>
            <strong>{t.subject}</strong>
            <div className="small muted">{t.company} · {t.createdByName}</div>
            <div className="small faint">{ago(t.updatedAt)} · {t._count.messages} رسالة{t.assignee ? ` · ${t.assignee}` : ''}</div>
          </button>
        ))}
        {!list.length && <div className="empty">لا تذاكر هنا</div>}
      </aside>

      <section className="ticket-view card">
        {!sel ? <div className="empty">اختر تذكرة لعرضها</div> : (
          <>
            <div className="card-head">
              <div>
                <div className="faint small">#{sel.number} · {CATEGORY[sel.category] ?? sel.category} · {sel.company?.name}{sel.company?.planRef ? ` (${sel.company.planRef.name})` : ''}{sel.company?.isDemo ? ' · تجريبية' : ''}</div>
                <h2>{sel.subject}</h2>
              </div>
              <div className="row-actions">
                <select value={sel.status} disabled={busy} onChange={(e) => set({ status: e.target.value })}>
                  {Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
                </select>
                <select value={sel.priority} disabled={busy} onChange={(e) => set({ priority: e.target.value })}>
                  {Object.entries(PRIORITY).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
                </select>
                <select value={sel.assignedToId ?? ''} disabled={busy} onChange={(e) => set({ assignedToId: e.target.value || null })}>
                  <option value="">غير مسندة</option>
                  {team.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
            </div>
            {sel.context && Object.keys(sel.context).length > 0 && (
              <div className="faint small">فُتحت من: {[sel.context.page, sel.context.browser].filter(Boolean).join(' · ')}</div>
            )}
            {sel.rating && <div className="small">تقييم العميل: {'★'.repeat(sel.rating)}{'☆'.repeat(5 - sel.rating)}</div>}
            <div className="thread">
              {sel.messages.map((m) => (
                <div key={m.id} className={`msg ${m.authorKind === 'PLATFORM' ? 'mine' : ''} ${m.internal ? 'internal' : ''}`}>
                  <div className="msg-head"><strong>{m.authorName}</strong>{m.internal && <span className="badge b-warn">ملاحظة داخلية</span>}<span className="faint small">{fmtDate(m.createdAt)}</span></div>
                  <div className="msg-body">{m.body}</div>
                </div>
              ))}
            </div>
            <ErrorBox error={error} />
            {sel.status === 'CLOSED' && <p className="faint small">أغلق العميل هذه التذكرة؛ تستطيع إضافة ملاحظة داخلية فقط.</p>}
            {(
              <div className="reply-box">
                <textarea rows={4} value={reply} onChange={(e) => setReply(e.target.value)}
                  placeholder={internal ? 'ملاحظة لفريق المنصة فقط — لا يراها العميل' : `ردك على ${sel.createdByName}…`} />
                <div className="reply-actions">
                  <label className="check small"><input type="checkbox" checked={internal || sel.status === 'CLOSED'} disabled={sel.status === 'CLOSED'} onChange={(e) => setInternal(e.target.checked)} /> ملاحظة داخلية</label>
                  {!internal && sel.status !== 'CLOSED' && (
                    <label className="small">بعد الإرسال:
                      <select value={after} onChange={(e) => setAfter(e.target.value)}>
                        <option value="WAITING">بانتظار رد العميل</option>
                        <option value="RESOLVED">تم الحل</option>
                        <option value="OPEN">ما زالت قيد المعالجة</option>
                      </select>
                    </label>
                  )}
                  <button className="btn primary" disabled={busy || !reply.trim()} onClick={send}>{internal ? 'حفظ الملاحظة' : 'إرسال الرد'}</button>
                </div>
              </div>
            )}
            <p className="faint small">الرد يظهر للعميل في صفحة «الدعم الفني» في لوحته، مع شارة على القائمة.</p>
          </>
        )}
      </section>
    </div>
  );
}
