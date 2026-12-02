'use client';

import { useMemo, useState } from 'react';
import { FilterTiles, ListToolbar, Pager, Tile, matches, usePaged } from '../../components/BigList';
import { arDays } from '../../lib/arabic';

export interface ZDevice {
  id: string;
  name: string;
  branch: { id: string; name: string; code: string | null; ownership: string; region: { name: string } | null; franchisee: { name: string } | null };
  zatcaStatus: 'NONE' | 'COMPLIANCE' | 'ACTIVE' | 'FAILED';
  zatcaEnv: string | null;
  zatcaCsidExpires: string | null;
  zatcaKeyOnDevice?: boolean;
  /** م8: الشهادة منتهية أو تنتهي خلال 30 يومًا */
  certExpiry?: { level: 'expired' | 'urgent' | 'soon'; days: number; text: string } | null;
  zatcaOnboardedAt: string | null;
  zatcaLog: { step: string; ok: boolean; detail?: string }[] | null;
  invoiceCounter: number;
  pendingDocuments: number;
  failedDocuments?: number;
  lastSyncAt?: string | null;
}

const DEVICE_STATUS: Record<string, { label: string; cls: string }> = {
  NONE: { label: 'غير مربوط', cls: 'b-wait' },
  COMPLIANCE: { label: 'ربط غير مكتمل', cls: 'b-warn' },
  ACTIVE: { label: 'مربوط', cls: 'b-ok' },
  FAILED: { label: 'فشل الربط', cls: 'b-err' },
};
type Issue = 'UNLINKED' | 'CERT' | 'FAILED' | 'BACKLOG';
type GroupMode = 'none' | 'region' | 'franchisee' | 'branch';
const GROUPS: [GroupMode, string][] = [['none', 'بدون'], ['branch', 'الفرع'], ['region', 'المنطقة'], ['franchisee', 'الملكية / شركة الامتياز']];

/**
 * ربط أجهزة الكاشير بمنصة فاتورة — مصمّمة لمئات الفروع وآلاف الأجهزة:
 * مربعات عدّ للمشكلات (غير مربوط، شهادة تنتهي، مستندات مرفوضة، متراكمة)، والافتراضي «يحتاج متابعة».
 */
export default function DevicesCard({ devices, env, envs, onOnboard }: {
  devices: ZDevice[]; env: string; envs: { v: string; label: string }[]; onOnboard: (d: ZDevice) => void;
}) {
  const [f, setF] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [g, setG] = useState<GroupMode>('none');

  const issuesOf = (d: ZDevice): Issue[] => {
    const out: Issue[] = [];
    if (d.zatcaStatus !== 'ACTIVE' || d.zatcaEnv !== env) out.push('UNLINKED');
    if (d.certExpiry) out.push('CERT');
    if ((d.failedDocuments ?? 0) > 0) out.push('FAILED');
    if (d.pendingDocuments > 0) out.push('BACKLOG');
    return out;
  };
  const withIssues = useMemo(() => devices.map((d) => ({ d, issues: issuesOf(d) })), // eslint-disable-next-line react-hooks/exhaustive-deps
    [devices, env]);
  const n = (k: Issue) => withIssues.filter((x) => x.issues.includes(k)).length;
  const attn = withIssues.filter((x) => x.issues.length).length;
  const healthy = devices.length - attn;
  const filt = f ?? (attn ? 'ATTN' : '');
  const tiles: Tile[] = [
    { key: 'ATTN', label: 'يحتاج متابعة', count: attn, tone: attn ? 'err' : 'ok' },
    { key: 'UNLINKED', label: 'غير مربوط / بيئة أخرى', count: n('UNLINKED'), tone: n('UNLINKED') ? 'err' : 'muted', hint: 'فواتيره لا تُرسل للهيئة حتى يُربط' },
    { key: 'CERT', label: 'شهادة منتهية أو تنتهي خلال 30 يومًا', count: n('CERT'), tone: n('CERT') ? 'warn' : 'muted' },
    { key: 'FAILED', label: 'عليه مستندات مرفوضة / فاشلة', count: n('FAILED'), tone: n('FAILED') ? 'err' : 'muted' },
    { key: 'BACKLOG', label: 'عليه مستندات بانتظار الإرسال', count: n('BACKLOG'), tone: n('BACKLOG') ? 'warn' : 'muted' },
    { key: 'OK', label: 'مربوط وسليم', count: healthy, tone: 'ok' },
    { key: '', label: 'كل الأجهزة', count: devices.length, tone: 'info' },
  ];
  const groupKey = (d: ZDevice) => g === 'branch' ? `${d.branch.code ? `${d.branch.code} · ` : ''}${d.branch.name}`
    : g === 'region' ? d.branch.region?.name ?? 'بدون منطقة'
      : g === 'franchisee' ? (d.branch.ownership === 'FRANCHISE' ? `امتياز: ${d.branch.franchisee?.name ?? '—'}` : 'الفروع المملوكة') : '';
  const severity = (x: { d: ZDevice; issues: Issue[] }) =>
    (x.issues.includes('UNLINKED') ? 0 : x.issues.includes('FAILED') ? 1 : x.d.certExpiry?.level === 'expired' ? 1 : x.issues.includes('CERT') ? 2 : x.issues.includes('BACKLOG') ? 3 : 4);
  const rows = useMemo(() => withIssues
    .filter((x) => !filt || (filt === 'ATTN' ? x.issues.length > 0 : filt === 'OK' ? !x.issues.length : x.issues.includes(filt as Issue)))
    .filter((x) => matches(q, x.d.name, x.d.branch.name, x.d.branch.code, x.d.branch.region?.name, x.d.branch.franchisee?.name))
    .map((x) => ({ ...x, grp: groupKey(x.d) }))
    .sort((a, b) => a.grp.localeCompare(b.grp, 'ar') || severity(a) - severity(b) || (a.d.certExpiry?.days ?? 1e9) - (b.d.certExpiry?.days ?? 1e9)
      || a.d.branch.name.localeCompare(b.d.branch.name, 'ar')), // eslint-disable-next-line react-hooks/exhaustive-deps
  [withIssues, filt, q, g]);
  const p = usePaged(rows, 50, `${filt}|${q}|${g}`);
  // الأقرب انتهاءً أولًا (المنتهية قبل غيرها)
  const expiring = useMemo(() => devices.filter((d) => d.certExpiry).sort((x, y) => x.certExpiry!.days - y.certExpiry!.days), [devices]);

  return (
    <div className="card mt">
      <div className="card-head">
        <h2>ربط أجهزة الكاشير بمنصة فاتورة</h2>
        <span className="muted small">{devices.length} جهاز في {new Set(devices.map((d) => d.branch.id)).size} فرع</span>
      </div>
      <p className="muted small">
        كل جهاز كاشير وحدة إصدار مستقلة (EGS) لها شهادة خاصة. للحصول على OTP: بوابة فاتورة ← تسجيل وحدة جديدة.
        في بوابة المطورين استخدم 123345.
      </p>
      {expiring.length > 0 && (
        <div className="warn-box">
          <strong>شهادات أجهزة تحتاج تجديدًا ({expiring.length}):</strong>
          <ul className="cert-list">
            {expiring.slice(0, 8).map((d) => (
              <li key={d.id}><strong>{d.name}</strong> ({d.branch.name}): {d.certExpiry!.text}</li>
            ))}
          </ul>
          {expiring.length > 8 && <span className="small">و{expiring.length - 8} غيرها — اختر بطاقة الشهادات أدناه لعرضها كلها.</span>}
        </div>
      )}
      <FilterTiles tiles={tiles} value={filt} onChange={setF} />
      <ListToolbar q={q} onQ={setQ} groupBy={g} onGroupBy={(x) => setG(x as GroupMode)} groupOptions={GROUPS}>
        <span className="muted small">{rows.length} جهاز</span>
      </ListToolbar>
      <div className="table-scroll">
        <table className="no-sort">
          <thead><tr><th>الجهاز</th><th>الفرع</th><th>الحالة</th><th>البيئة</th><th>الشهادة حتى</th><th>آخر فاتورة</th><th>معلّقة</th><th>مرفوضة</th><th></th></tr></thead>
          <tbody>
            {p.slice.map(({ d, grp }, i) => {
              const st = DEVICE_STATUS[d.zatcaStatus] ?? DEVICE_STATUS.NONE;
              const envMismatch = d.zatcaStatus === 'ACTIVE' && d.zatcaEnv !== env;
              const head = g !== 'none' && (i === 0 || p.slice[i - 1].grp !== grp) ? grp : null;
              return (
                <DeviceRow key={d.id} head={head}>
                  <td><strong>{d.name}</strong></td>
                  <td className="small">{d.branch.code && <span className="mono muted" dir="ltr">{d.branch.code} · </span>}{d.branch.name}</td>
                  <td><span className={`badge ${st.cls}`}>{st.label}</span>
                    {envMismatch && <div className="warn-text small">مربوط ببيئة أخرى</div>}</td>
                  <td className="small">{envs.find((e) => e.v === d.zatcaEnv)?.label ?? '—'}</td>
                  <td className="small" title={d.certExpiry?.text}>
                    {d.zatcaCsidExpires ? d.zatcaCsidExpires.slice(0, 10) : '—'}
                    {d.certExpiry && (
                      <div className={d.certExpiry.level === 'soon' ? 'warn-text small' : 'danger-text small'}>
                        {d.certExpiry.level === 'expired' ? 'منتهية' : `باقي ${arDays(d.certExpiry.days)}`}
                      </div>
                    )}
                  </td>
                  <td className="small">{d.invoiceCounter}</td>
                  <td className={`small ${d.pendingDocuments ? 'warn-text' : ''}`}>{d.pendingDocuments}</td>
                  <td className={`small ${d.failedDocuments ? 'neg' : ''}`}>{d.failedDocuments ?? 0}</td>
                  <td>
                    <button className="btn small" onClick={() => onOnboard(d)}>
                      {d.zatcaStatus === 'ACTIVE' && !envMismatch ? 'إعادة الربط' : 'ربط'}
                    </button>
                  </td>
                </DeviceRow>
              );
            })}
            {!rows.length && <tr><td colSpan={9} className="muted">{filt === 'ATTN' ? '✓ كل الأجهزة مربوطة وسليمة' : devices.length ? 'لا نتائج' : 'لا توجد أجهزة كاشير نشطة'}</td></tr>}
          </tbody>
        </table>
      </div>
      <Pager p={p} />
    </div>
  );
}

function DeviceRow({ head, children }: { head: string | null; children: React.ReactNode }) {
  return (
    <>
      {head && <tr className="group-row"><td colSpan={9}>{head}</td></tr>}
      <tr>{children}</tr>
    </>
  );
}
