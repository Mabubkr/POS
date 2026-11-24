'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, post } from '../../lib/api';
import { CATEGORY, STATUS } from '../../lib/support';
import { canAny } from '../../lib/api';
import { useFrame } from '../../components/AppFrame';
import SupportAccessCard from '../../components/SupportAccess';

interface Ticket {
  id: string; number: number; subject: string; category: string; priority: string; status: string; createdByName: string;
  createdAt: string; updatedAt: string; needsYou: boolean; _count: { messages: number };
}
interface Full extends Omit<Ticket, 'needsYou' | '_count'> {
  rating: number | null;
  messages: { id: string; authorKind: string; authorName: string; body: string; createdAt: string }[];
}
const fmt = (d: string) => new Date(d).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' });
/** آخر شاشة فتحها المستخدم قبل الدعم (يحفظها الإطار العام في الجلسة) */
const lastPage = () => {
  try { return sessionStorage.getItem('pos_last_page') ?? ''; } catch { return ''; }
};

export default function SupportPage() {
  const { session } = useFrame();
  // منح إذن دخول الدعم لمن يملك إدارة الموظفين (ولا يظهر داخل جلسة الدعم نفسها)
  const canGrant = !!session && !session.support && canAny(session, ['org.users']);
  const [list, setList] = useState<Ticket[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [sel, setSel] = useState<Full | null>(null);
  const [form, setForm] = useState<{ subject: string; category: string; priority: string; body: string } | null>(null);
  const [reply, setReply] = useState('');
  const [rate, setRate] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<Ticket[]>('/support/tickets').then((r) => { setList(r); setLoaded(true); }).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const open = async (id: string) => {
    setError(null);
    try { setSel(await api<Full>(`/support/tickets/${id}`)); setReply(''); setRate(null); } catch (e) { setError((e as Error).message); }
  };

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const submit = () => form && run(async () => {
    const r = await post<{ id: string }>('/support/tickets', {
      ...form,
      // يساعد فريق الدعم: من أين فُتحت التذكرة وبأي متصفح
      context: { page: lastPage(), browser: navigator.userAgent.slice(0, 160) },
    });
    setForm(null);
    await load();
    await open(r.id);
  });
  const send = () => sel && run(async () => {
    await post(`/support/tickets/${sel.id}/reply`, { body: reply });
    setReply('');
    await Promise.all([open(sel.id), load()]);
  });
  const close = () => sel && run(async () => {
    await post(`/support/tickets/${sel.id}/close`, { rating: rate ?? undefined });
    await Promise.all([open(sel.id), load()]);
  });

  return (
    <Shell title="الدعم الفني" noExport actions={<button className="btn primary" onClick={() => setForm({ subject: '', category: 'QUESTION', priority: 'NORMAL', body: '' })}>+ تذكرة جديدة</button>}>
      <ErrorBox error={form ? null : error} />
      {canGrant && <SupportAccessCard ticketId={sel && sel.status !== 'CLOSED' ? sel.id : undefined} ticketNumber={sel && sel.status !== 'CLOSED' ? sel.number : undefined} />}
      <div className="support-split">
        <aside className="ticket-list">
          {list.map((t) => (
            <button key={t.id} className={`ticket-item ${sel?.id === t.id ? 'on' : ''} ${t.needsYou ? 'needs' : ''}`} onClick={() => open(t.id)}>
              <div className="ti-top"><span className="faint small">#{t.number}</span> <span className={`badge ${STATUS[t.status]?.[1]}`}>{STATUS[t.status]?.[0]}</span></div>
              <strong>{t.subject}</strong>
              <div className="small faint">{CATEGORY[t.category]} · {t.createdByName} · {fmt(t.updatedAt)}</div>
            </button>
          ))}
          {loaded && !list.length && (
            <div className="card empty">
              <p style={{ marginTop: 0 }}>لا تذاكر بعد.</p>
              <p className="small">عندك سؤال أو مشكلة؟ افتح تذكرة ونرد عليك هنا. قد تجد الجواب أسرع في <a href="/guide">دليل الاستخدام</a>.</p>
            </div>
          )}
        </aside>
        <section className="ticket-view card">
          {!sel ? <div className="empty">{list.length ? 'اختر تذكرة لعرض المحادثة' : 'تظهر المحادثة هنا'}</div> : (
            <>
              <div className="card-head">
                <div>
                  <div className="faint small">#{sel.number} · {CATEGORY[sel.category]} · فُتحت {fmt(sel.createdAt)}</div>
                  <h2>{sel.subject}</h2>
                </div>
                <span className={`badge ${STATUS[sel.status]?.[1]}`}>{STATUS[sel.status]?.[0]}</span>
              </div>
              <div className="thread">
                {sel.messages.map((m) => (
                  <div key={m.id} className={`msg ${m.authorKind === 'USER' ? 'mine' : 'theirs'}`}>
                    <div className="msg-head"><strong>{m.authorKind === 'PLATFORM' ? `${m.authorName} · الدعم الفني` : m.authorName}</strong><span className="faint small">{fmt(m.createdAt)}</span></div>
                    <div className="msg-body">{m.body}</div>
                  </div>
                ))}
              </div>
              <ErrorBox error={error} />
              {sel.status === 'CLOSED' ? (
                <p className="muted small">هذه التذكرة مغلقة{sel.rating ? ` — قيّمتها ${'★'.repeat(sel.rating)}` : ''}. لأي أمر جديد افتح تذكرة جديدة.</p>
              ) : (
                <>
                  <div className="reply-box">
                    <textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="اكتب ردك أو أي تفاصيل إضافية…" />
                    <div className="reply-actions">
                      <button className="btn primary" disabled={busy || !reply.trim()} onClick={send}>إرسال</button>
                    </div>
                  </div>
                  {(sel.status === 'RESOLVED' || sel.status === 'WAITING') && (
                    <div className="close-box">
                      <span className="small">انحلّت المشكلة؟ قيّم الخدمة وأغلق التذكرة:</span>
                      <span className="stars" role="radiogroup" aria-label="التقييم">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button key={n} role="radio" aria-checked={rate === n} className={rate != null && n <= rate ? 'on' : ''} onClick={() => setRate(n)} aria-label={`${n} من 5`}>★</button>
                        ))}
                      </span>
                      <button className="btn small" disabled={busy} onClick={close}>إغلاق التذكرة</button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </section>
      </div>

      {form && (
        <Modal title="تذكرة دعم جديدة" onClose={() => setForm(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy || form.subject.trim().length < 4 || form.body.trim().length < 5} onClick={submit}>إرسال</button></>}>
          <div className="fields">
            <div className="row-2">
              <label>النوع
                <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                  {Object.entries(CATEGORY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              <label>الأهمية
                <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                  <option value="LOW">منخفضة</option>
                  <option value="NORMAL">عادية</option>
                  <option value="HIGH">مرتفعة (تعطّل العمل)</option>
                </select>
              </label>
            </div>
            <label>العنوان<input value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder="مثال: جهاز كاشير فرع الملقا لا يرسل المبيعات" /></label>
            <label>التفاصيل
              <textarea rows={6} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })}
                placeholder={'ماذا حدث؟ في أي شاشة؟ ومتى؟\nإن كانت المشكلة في الكاشير: الفرع واسم الجهاز ووقت المشكلة.'} />
            </label>
          </div>
        </Modal>
      )}
    </Shell>
  );
}
