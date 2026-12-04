'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { norm } from '../../components/SearchSelect';
import { api, Branch, Franchisee, loadPermissions, PermissionGroup, post, put, Region, regionTree, Role, User } from '../../lib/api';

interface UserForm {
  id?: string;
  code: string;
  codeLocked?: boolean;
  name: string;
  email: string;
  phone: string;
  password: string;
  pin: string;
  roleId: string;
  branchIds: string[];
  isActive: boolean;
  dataScope: 'ALL' | 'REGION' | 'FRANCHISEE' | 'BRANCHES';
  scopeRegionId: string;
  scopeFranchiseeId: string;
  hasPin?: boolean;
  legacyPin?: boolean;
  hasPassword?: boolean;
  pwMode: PwMode;
  /** عند كتابة المدير لكلمة المرور: يغيّرها الموظف عند أول دخول */
  mustChange: boolean;
  /** فقد الموظف جواله: إلغاء التحقق الثنائي ليعيد إعداده */
  resetTfa?: boolean;
}
interface RoleForm { id?: string; name: string; permissions: string[] }
/** NONE = بلا تغيير، TEMP = مؤقتة يولّدها النظام، SET = يكتبها المدير */
type PwMode = 'NONE' | 'TEMP' | 'SET';

/** صلاحيات شاشة الكاشير؛ أي صلاحية غيرها تعني دخول لوحة التحكم */
const CASHIER_PERMS = new Set(['orders.create', 'orders.pay', 'orders.discount', 'orders.void', 'orders.refund', 'shift.open', 'shift.close', 'shift.cash', 'reports.x']);
function roleKind(perms: string[]) {
  const all = perms.includes('*');
  return {
    cashier: all || perms.some((p) => CASHIER_PERMS.has(p)),
    dashboard: all || perms.some((p) => !CASHIER_PERMS.has(p)),
  };
}
const kindText = (perms: string[]) => {
  const k = roleKind(perms);
  if (k.cashier && k.dashboard) return 'يعمل على الكاشير (رمز PIN) ويدخل لوحة التحكم (بريد وكلمة مرور)';
  if (k.cashier) return 'يعمل على الكاشير فقط — يحتاج رمز PIN، ولا يدخل لوحة التحكم';
  if (k.dashboard) return 'يدخل لوحة التحكم فقط — يحتاج بريدًا وكلمة مرور، ولا يعمل على الكاشير';
  return 'لا صلاحيات بعد';
};

/** قوالب جاهزة للأدوار الشائعة: نقطة بداية تُعدَّل قبل الحفظ */
const ROLE_TEMPLATES: { name: string; permissions: string[] }[] = [
  { name: 'كاشير', permissions: ['orders.create', 'orders.pay', 'shift.open', 'shift.close', 'reports.x'] },
  { name: 'مشرف فرع', permissions: ['orders.create', 'orders.pay', 'orders.discount', 'orders.void', 'orders.refund', 'shift.open', 'shift.close', 'shift.cash', 'reports.x', 'reports.view', 'inventory.stock'] },
  { name: 'مدير مشتريات', permissions: ['inventory.items', 'inventory.suppliers', 'inventory.purchases', 'inventory.payments', 'inventory.stock', 'inventory.reports'] },
  { name: 'محاسب', permissions: ['reports.view', 'insights.view', 'zatca.view', 'periods.close', 'shifts.recount', 'inventory.reports', 'inventory.payments', 'audit.view'] },
  { name: 'مسؤول أسطول', permissions: ['fleet.manage', 'reports.view'] },
  { name: 'مدير منطقة', permissions: ['reports.view', 'insights.view', 'inventory.reports', 'inventory.stock', 'zatca.view', 'shifts.recount'] },
];

export default function UsersPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [regions, setRegions] = useState<Region[]>([]);
  const [franchisees, setFranchisees] = useState<Franchisee[]>([]);
  const [perms, setPerms] = useState<Record<string, string>>({});
  const [groups, setGroups] = useState<PermissionGroup[]>([]);
  const [userForm, setUserForm] = useState<UserForm | null>(null);
  const [roleForm, setRoleForm] = useState<RoleForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** كلمة مرور مؤقتة تُعرض مرة واحدة بعد الحفظ */
  const [issued, setIssued] = useState<{ name: string; email: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [branchQ, setBranchQ] = useState('');

  const load = useCallback(async () => {
    try {
      const [u, r, b, p] = await Promise.all([
        api<User[]>('/admin/users'),
        api<Role[]>('/admin/roles'),
        api<Branch[]>('/admin/branches'),
        loadPermissions(),
      ]);
      setUsers(u);
      setRoles(r);
      setBranches(b);
      setPerms(p.labels);
      api<Region[]>('/admin/regions').then(setRegions).catch(() => undefined);
      api<Franchisee[]>('/admin/franchisees').then(setFranchisees).catch(() => undefined);
      setGroups(p.groups);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const branchName = (id: string) => branches.find((b) => b.id === id)?.name ?? '';

  async function submit<T>(fn: () => Promise<T>, close: (res: T) => void) {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      close(res);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function saveUser() {
    const f = userForm!;
    if (!f.name.trim()) return setError('الاسم مطلوب');
    if (!f.roleId) return setError('اختر الدور');
    const kind = roleKind(roles.find((r) => r.id === f.roleId)?.permissions ?? []);
    // دور الكاشير فقط لا نطاق بيانات له في اللوحة
    const scope: UserForm['dataScope'] = kind.dashboard ? f.dataScope : 'ALL';
    if (scope === 'REGION' && !f.scopeRegionId) return setError('اختر المنطقة التي يراها المستخدم');
    if (scope === 'FRANCHISEE' && !f.scopeFranchiseeId) return setError('اختر شركة الامتياز التي يراها المستخدم');
    const allowed = new Set((branchesInScope({ ...f, dataScope: scope }) ?? []).map((b) => b.id));
    const branchIds = f.branchIds.filter((id) => allowed.has(id));
    if (!branchIds.length) return setError('اختر فرعًا واحدًا على الأقل');
    const pin = kind.cashier ? f.pin : '';
    const pwMode: PwMode = kind.dashboard ? f.pwMode : 'NONE';
    if (pwMode === 'SET' && f.password.length < 8) return setError('كلمة المرور 8 أحرف على الأقل');
    if (!f.id && kind.cashier && !kind.dashboard && !pin) return setError('أدخل رمز PIN — هذا الدور يعمل على الكاشير');
    if (!f.id && !pin && pwMode === 'NONE') return setError('أدخل رمز PIN للكاشير أو أنشئ كلمة مرور للوحة التحكم');
    if (pwMode !== 'NONE' && !f.email.trim()) return setError('الدخول للوحة التحكم يحتاج بريدًا إلكترونيًا');
    const body = {
      name: f.name.trim(),
      ...(f.codeLocked ? {} : { code: f.code.trim() || undefined }),
      email: f.email.trim() || undefined,
      phone: f.phone.trim(),
      ...(pwMode === 'TEMP' ? { passwordMode: 'TEMP' } : {}),
      ...(pwMode === 'SET' ? { passwordMode: 'SET', password: f.password, mustChangePassword: f.mustChange } : {}),
      pin: pin || undefined,
      ...(f.resetTfa ? { resetTwoFactor: true } : {}),
      roleId: f.roleId,
      branchIds,
      isActive: f.isActive,
      dataScope: scope,
      scopeRegionId: scope === 'REGION' ? f.scopeRegionId || undefined : undefined,
      scopeFranchiseeId: scope === 'FRANCHISEE' ? f.scopeFranchiseeId || undefined : undefined,
    };
    submit(
      () => (f.id ? put<{ tempPassword?: string }>(`/admin/users/${f.id}`, body) : post<{ tempPassword?: string }>('/admin/users', body)),
      (res) => {
        setUserForm(null);
        if (res?.tempPassword) {
          setCopied(false);
          setIssued({ name: f.name.trim(), email: f.email.trim(), password: res.tempPassword });
        }
      },
    );
  }

  function saveRole() {
    const f = roleForm!;
    if (!f.name.trim()) return setError('اسم الدور مطلوب');
    const body = { name: f.name.trim(), permissions: f.permissions };
    submit(() => (f.id ? put(`/admin/roles/${f.id}`, body) : post('/admin/roles', body)), () => setRoleForm(null));
  }

  const scopeLabel = (u: User) => {
    switch (u.dataScope) {
      case 'REGION': return `منطقة ${regions.find((r) => r.id === u.scopeRegionId)?.name ?? ''}`;
      case 'FRANCHISEE': return `امتياز: ${franchisees.find((f) => f.id === u.scopeFranchiseeId)?.name ?? ''}`;
      case 'BRANCHES': return 'فروعه فقط';
      default: return 'كل الفروع';
    }
  };
  const formRole = userForm ? roles.find((r) => r.id === userForm.roleId) : undefined;
  const formKind = roleKind(formRole?.permissions ?? []);
  const pinLong = !!formRole && (formRole.permissions.includes('*') || formRole.permissions.some((p) => ['orders.void', 'orders.refund', 'orders.discount', 'shift.cash'].includes(p)));
  const u0 = userForm?.id ? users.find((u) => u.id === userForm.id) : undefined;
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  /** فروع نطاق البيانات: شركة امتياز = فروعها، منطقة = فروعها وما تحتها، غير ذلك = كل الفروع. null = النطاق لم يُحدَّد بعد */
  const branchesInScope = (f: Pick<UserForm, 'dataScope' | 'scopeRegionId' | 'scopeFranchiseeId'>): Branch[] | null => {
    if (f.dataScope === 'FRANCHISEE') return f.scopeFranchiseeId ? branches.filter((b) => b.franchiseeId === f.scopeFranchiseeId) : null;
    if (f.dataScope === 'REGION') {
      if (!f.scopeRegionId) return null;
      const ids = new Set([f.scopeRegionId]);
      for (let grew = true; grew;) {
        grew = false;
        for (const r of regions) if (r.parentId && ids.has(r.parentId) && !ids.has(r.id)) { ids.add(r.id); grew = true; }
      }
      return branches.filter((b) => b.regionId && ids.has(b.regionId));
    }
    return branches;
  };
  /** تغيير النطاق يعيد اختيار الفروع: كل فروع النطاق الجديد محددة، ويمكن إلغاء بعضها */
  const setScope = (patch: Partial<Pick<UserForm, 'dataScope' | 'scopeRegionId' | 'scopeFranchiseeId'>>) => {
    if (!userForm) return;
    const next = { ...userForm, ...patch };
    const inScope = branchesInScope(next);
    const narrowed = next.dataScope === 'FRANCHISEE' || next.dataScope === 'REGION';
    setUserForm({ ...next, branchIds: narrowed ? (inScope ?? []).map((b) => b.id) : next.branchIds });
  };
  // دور الكاشير فقط لا يملك نطاق بيانات: يرى كل الفروع للاختيار
  const formScope = userForm && formKind.dashboard ? branchesInScope(userForm) : branches;
  const scopePending = formScope === null;
  const formBranches = formScope ?? [];
  const scopeNote = !userForm || !formKind.dashboard || scopePending ? '' : userForm.dataScope === 'FRANCHISEE'
    ? `فروع ${franchisees.find((x) => x.id === userForm.scopeFranchiseeId)?.name ?? 'الشركة'}`
    : userForm.dataScope === 'REGION' ? `فروع ${regions.find((x) => x.id === userForm.scopeRegionId)?.name ?? 'المنطقة'}` : '';

  return (
    <Shell
      title="الموظفون والصلاحيات"
      actions={<>
        <button className="btn" onClick={() => setRoleForm({ name: '', permissions: [] })}>+ دور</button>
        <button className="btn primary" onClick={() => setUserForm({
          code: '', name: '', email: '', phone: '', password: '', pin: '', roleId: roles[0]?.id ?? '', branchIds: branches.map((b) => b.id), isActive: true,
          dataScope: 'ALL', scopeRegionId: '', scopeFranchiseeId: '', pwMode: 'TEMP', mustChange: true,
        })}>+ موظف</button>
      </>}
    >
      <ErrorBox error={userForm || roleForm ? null : error} />
      <div className="card">
        <table>
          <thead><tr><th>الكود</th><th>الاسم</th><th>الدور</th><th>الفروع</th><th>يرى في اللوحة</th><th>الدخول</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className={u.isActive ? '' : 'dim'}>
                <td dir="ltr" className="mono small">{u.code ?? '—'}</td>
                <td><strong>{u.name}</strong>{u.email && <div className="muted small" dir="ltr">{u.email}</div>}</td>
                <td>{u.role.name}</td>
                <td className="small" title={u.branchIds.length > 3 ? u.branchIds.map(branchName).join('، ') : undefined}>
                  {!u.branchIds.length ? <span className="faint">لم تُحدد فروع</span>
                    : u.branchIds.length === branches.length && branches.length > 3
                    ? `كل الفروع (${branches.length})`
                    : u.branchIds.slice(0, 3).map(branchName).join('، ') + (u.branchIds.length > 3 ? ` و${u.branchIds.length - 3} أخرى` : '')}
                </td>
                <td className="small">{roleKind(u.role.permissions).dashboard ? scopeLabel(u) : <span className="faint">لا يدخل اللوحة</span>}</td>
                <td className="small">{[u.hasPin && 'PIN كاشير', u.hasPassword && 'لوحة التحكم'].filter(Boolean).join(' · ') || '—'}{u.mustChangePassword && <span className="badge b-warn" title="لم يغيّر كلمة المرور المؤقتة بعد"> مؤقتة</span>}{u.twoFactor && <span className="badge b-ok" title="التحقق الثنائي مفعّل"> تحقق ثنائي</span>}{u.legacyPin && <span className="badge b-warn" title="رمز بصيغة تشفير قديمة أضعف — أعد تعيينه"> أعد تعيين الرمز</span>}</td>
                <td>{u.isActive ? 'نشط' : 'موقوف'}</td>
                <td>
                  <button className="btn small" onClick={() => setUserForm({
                    id: u.id, code: u.code ?? '', codeLocked: !!u.code, name: u.name, email: u.email ?? '', phone: u.phone ?? '', password: '', pin: '', roleId: u.roleId,
                    branchIds: u.branchIds, isActive: u.isActive, hasPin: u.hasPin, hasPassword: u.hasPassword,
                    dataScope: u.dataScope ?? 'ALL', scopeRegionId: u.scopeRegionId ?? '', scopeFranchiseeId: u.scopeFranchiseeId ?? '',
                    pwMode: 'NONE', mustChange: true,
                  })}>تعديل</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="mt">الأدوار</h2>
      <div className="cards">
        {roles.map((r) => (
          <div key={r.id} className="card">
            <div className="card-head">
              <h2>{r.name}</h2>
              <button className="btn small" onClick={() => setRoleForm({ id: r.id, name: r.name, permissions: r.permissions })}>تعديل</button>
            </div>
            <p className="muted small">{r._count?.users ?? 0} موظف · {kindText(r.permissions)}</p>
            <div className="chips">
              {r.permissions.includes('*')
                ? <span className="chip on">كل الصلاحيات</span>
                : r.permissions.map((p) => <span key={p} className="chip">{perms[p] ?? p}</span>)}
            </div>
          </div>
        ))}
      </div>

      {userForm && (
        <Modal title={userForm.id ? 'تعديل موظف' : 'موظف جديد'} onClose={() => setUserForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setUserForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy} onClick={saveUser}>حفظ</button>
          </>}>
          <div className="fields">
            <div className="row-2">
              <label>الاسم *<input value={userForm.name} onChange={(e) => setUserForm({ ...userForm, name: e.target.value })} /></label>
              <label>كود البائع {userForm.codeLocked ? '(ثابت)' : '(فارغ = تلقائي)'}
                <input dir="ltr" value={userForm.code} disabled={userForm.codeLocked} placeholder="EMP-0001" maxLength={32}
                  onChange={(e) => setUserForm({ ...userForm, code: e.target.value.toUpperCase() })} />
              </label>
            </div>
            <label>الجوال (لرسائل النظام، مثل رابط الرحلة للسائق)
              <input type="tel" dir="ltr" inputMode="tel" maxLength={20} placeholder="05xxxxxxxx" value={userForm.phone}
                onChange={(e) => setUserForm({ ...userForm, phone: e.target.value })} />
            </label>
            <label>الدور *
              <select value={userForm.roleId} onChange={(e) => setUserForm({ ...userForm, roleId: e.target.value })}>
                {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </label>
            <p className="muted small" style={{ margin: 0 }}>{kindText(formRole?.permissions ?? [])}</p>
            {formKind.cashier && (
              <label>رمز PIN للكاشير ({pinLong ? '6 أرقام لأن الدور يملك الإلغاء أو المرتجع أو الخصم أو النقد' : '4–6 أرقام'}){userForm.hasPin && <span className="muted small"> — اتركه فارغًا لإبقاء الحالي</span>}
                <input inputMode="numeric" dir="ltr" maxLength={6} value={userForm.pin}
                  onChange={(e) => setUserForm({ ...userForm, pin: e.target.value.replace(/\D/g, '') })} />
              </label>
            )}
            {formKind.dashboard && (
              <fieldset className="login-box">
                <legend><strong>الدخول للوحة التحكم</strong></legend>
                <label>البريد الإلكتروني<input type="email" dir="ltr" value={userForm.email} onChange={(e) => setUserForm({ ...userForm, email: e.target.value })} /></label>
                {userForm.pwMode === 'NONE' ? (
                  <div className="row">
                    <span className="muted small">{userForm.hasPassword ? (u0?.mustChangePassword ? 'له كلمة مرور مؤقتة لم يغيّرها بعد' : 'له كلمة مرور') : 'لا يملك كلمة مرور بعد'}</span>
                    <button type="button" className="btn small" onClick={() => setUserForm({ ...userForm, pwMode: 'TEMP' })}>
                      {userForm.hasPassword ? 'إعادة تعيين كلمة المرور' : 'إنشاء كلمة مرور'}
                    </button>
                  </div>
                ) : (
                  <>
                    <label className="inline check">
                      <input type="radio" checked={userForm.pwMode === 'TEMP'} onChange={() => setUserForm({ ...userForm, pwMode: 'TEMP' })} />
                      كلمة مرور مؤقتة يولّدها النظام (مستحسن) — تظهر لك مرة واحدة بعد الحفظ، ويغيّرها الموظف عند أول دخول
                    </label>
                    <label className="inline check">
                      <input type="radio" checked={userForm.pwMode === 'SET'} onChange={() => setUserForm({ ...userForm, pwMode: 'SET' })} />
                      أكتبها بنفسي
                    </label>
                    {userForm.pwMode === 'SET' && (
                      <>
                        <label>كلمة المرور (8 أحرف على الأقل)
                          <input type="text" dir="ltr" autoComplete="new-password" value={userForm.password} onChange={(e) => setUserForm({ ...userForm, password: e.target.value })} />
                        </label>
                        <label className="inline check">
                          <input type="checkbox" checked={userForm.mustChange} onChange={(e) => setUserForm({ ...userForm, mustChange: e.target.checked })} />
                          يغيّرها الموظف عند أول دخول
                        </label>
                      </>
                    )}
                    {userForm.id && (
                      <button type="button" className="btn small" onClick={() => setUserForm({ ...userForm, pwMode: 'NONE', password: '' })}>تراجع — بلا تغيير</button>
                    )}
                  </>
                )}
                {u0?.twoFactor && (
                  <div className="row">
                    <span className="muted small">{userForm.resetTfa ? 'سيُلغى التحقق الثنائي عند الحفظ، ويعيد إعداده عند دخوله التالي' : 'التحقق الثنائي مفعّل'}</span>
                    <button type="button" className="btn small" onClick={() => setUserForm({ ...userForm, resetTfa: !userForm.resetTfa })}>
                      {userForm.resetTfa ? 'تراجع' : 'إعادة ضبط (فقد جواله)'}
                    </button>
                  </div>
                )}
              </fieldset>
            )}
            {formKind.dashboard && <div className="row-2">
              <label>نطاق البيانات في لوحة التحكم
                <select value={userForm.dataScope} onChange={(e) => setScope({ dataScope: e.target.value as UserForm['dataScope'] })}>
                  <option value="ALL">كل الفروع (الإدارة المركزية)</option>
                  <option value="REGION">منطقة وما تحتها (مدير منطقة)</option>
                  <option value="FRANCHISEE">فروع شركة امتياز</option>
                  <option value="BRANCHES">فروع محددة فقط</option>
                </select>
              </label>
              {userForm.dataScope === 'REGION' && (
                <label>المنطقة
                  <select value={userForm.scopeRegionId} onChange={(e) => setScope({ scopeRegionId: e.target.value })}>
                    <option value="">— اختر —</option>
                    {regionTree(regions).map((r) => <option key={r.id} value={r.id}>{'  '.repeat(r.depth)}{r.name}</option>)}
                  </select>
                </label>
              )}
              {userForm.dataScope === 'FRANCHISEE' && (
                <label>شركة الامتياز
                  <select value={userForm.scopeFranchiseeId} onChange={(e) => setScope({ scopeFranchiseeId: e.target.value })}>
                    <option value="">— اختر —</option>
                    {franchisees.map((f) => <option key={f.id} value={f.id}>{f.code} · {f.name}</option>)}
                  </select>
                </label>
              )}
            </div>}
            {formKind.dashboard && userForm.dataScope !== 'ALL' && (
              <p className="muted small" style={{ margin: 0 }}>
                يرى التقارير ونهاية اليوم والمخزون والمستحقات لفروع نطاقه فقط، ولا يعدّل المنيو والأسعار والمستخدمين والإعدادات (للإدارة المركزية).
              </p>
            )}
            <div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <div className="label">الفروع التي يعمل بها{scopeNote ? <span className="muted small"> — {scopeNote}</span> : null}</div>
                {formBranches.length > 1 && (
                  <span className="row" style={{ gap: 6 }}>
                    <button type="button" className="btn small" onClick={() => setUserForm({ ...userForm, branchIds: formBranches.map((b) => b.id) })}>تحديد الكل</button>
                    <button type="button" className="btn small" onClick={() => setUserForm({ ...userForm, branchIds: [] })}>إلغاء التحديد</button>
                  </span>
                )}
              </div>
              {scopePending ? (
                <p className="muted small" style={{ margin: 0 }}>{userForm.dataScope === 'FRANCHISEE' ? 'اختر شركة الامتياز أولًا لتظهر فروعها' : 'اختر المنطقة أولًا لتظهر فروعها'}</p>
              ) : !formBranches.length ? (
                <p className="warn-text small" style={{ margin: 0 }}>{userForm.dataScope === 'FRANCHISEE' ? 'لا فروع لهذه الشركة بعد — اربط فروعها من صفحة الفروع' : 'لا فروع في هذه المنطقة بعد'}</p>
              ) : (
                <>
                {formBranches.length > 20 && (
                  <div className="row" style={{ gap: 8, margin: '6px 0' }}>
                    <input placeholder="ابحث عن فرع بالاسم أو الكود…" value={branchQ} onChange={(e) => setBranchQ(e.target.value)} style={{ maxWidth: 280 }} />
                    <span className="muted small">المحدد {userForm.branchIds.filter((id) => formBranches.some((b) => b.id === id)).length} من {formBranches.length}</span>
                  </div>
                )}
                <div className="chips" style={formBranches.length > 20 ? { maxHeight: 240, overflowY: 'auto' } : undefined}>
                  {formBranches.filter((b) => !branchQ.trim() || norm(`${b.code ?? ''} ${b.name}`).includes(norm(branchQ))).map((b) => (
                    <label key={b.id} className={`chip ${userForm.branchIds.includes(b.id) ? 'on' : ''}`}>
                      <input type="checkbox" hidden checked={userForm.branchIds.includes(b.id)}
                        onChange={() => setUserForm({ ...userForm, branchIds: toggle(userForm.branchIds, b.id) })} />
                      {b.name}
                    </label>
                  ))}
                </div>
                </>
              )}
            </div>
            <label className="inline check">
              <input type="checkbox" checked={userForm.isActive} onChange={(e) => setUserForm({ ...userForm, isActive: e.target.checked })} /> نشط
            </label>
          </div>
        </Modal>
      )}

      {issued && (
        <Modal title="كلمة المرور المؤقتة" onClose={() => setIssued(null)}
          footer={<button className="btn primary" onClick={() => setIssued(null)}>تم</button>}>
          <div className="fields">
            <p style={{ margin: 0 }}>سلّم هذه البيانات لـ<strong>{issued.name}</strong>. لن تظهر كلمة المرور مرة أخرى؛ وعند أول دخول يُطلب منه اختيار كلمة مرور خاصة به.</p>
            <label>البريد<input readOnly dir="ltr" value={issued.email} /></label>
            <label>كلمة المرور المؤقتة
              <div className="row-inline">
                <input readOnly dir="ltr" className="mono" value={issued.password} onFocus={(e) => e.target.select()} />
                <button type="button" className="btn small" onClick={() => {
                  navigator.clipboard?.writeText(issued.password).then(() => setCopied(true)).catch(() => undefined);
                }}>{copied ? 'نُسخت ✓' : 'نسخ'}</button>
              </div>
            </label>
          </div>
        </Modal>
      )}

      {roleForm && (
        <Modal title={roleForm.id ? 'تعديل الدور' : 'دور جديد'} onClose={() => setRoleForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setRoleForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy} onClick={saveRole}>حفظ</button>
          </>}>
          <div className="fields">
            {!roleForm.id && (
              <div>
                <div className="label">ابدأ من قالب (تعدّله قبل الحفظ)</div>
                <div className="chips">
                  {ROLE_TEMPLATES.map((t) => (
                    <button key={t.name} type="button" className="chip"
                      onClick={() => setRoleForm({ ...roleForm, name: roleForm.name || t.name, permissions: t.permissions.filter((p) => p in perms) })}>
                      {t.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <label>اسم الدور *<input value={roleForm.name} onChange={(e) => setRoleForm({ ...roleForm, name: e.target.value })} /></label>
            <p className="muted small" style={{ margin: 0 }}>{kindText(roleForm.permissions)}</p>
            <label className="inline check">
              <input type="checkbox" checked={roleForm.permissions.includes('*')}
                onChange={(e) => setRoleForm({ ...roleForm, permissions: e.target.checked ? ['*'] : [] })} />
              <strong>كل الصلاحيات (مالك / مدير عام)</strong>
            </label>
            {!roleForm.permissions.includes('*') && (
              <div className="perm-list">
                {groups.map((g) => (
                  <fieldset key={g.group} className="perm-group">
                    <legend>
                      <label className="inline check">
                        <input type="checkbox"
                          checked={g.items.every((i) => roleForm.permissions.includes(i.key))}
                          ref={(el) => {
                            if (el) el.indeterminate = g.items.some((i) => roleForm.permissions.includes(i.key)) && !g.items.every((i) => roleForm.permissions.includes(i.key));
                          }}
                          onChange={(e) => setRoleForm({
                            ...roleForm,
                            permissions: e.target.checked
                              ? [...new Set([...roleForm.permissions, ...g.items.map((i) => i.key)])]
                              : roleForm.permissions.filter((p) => !g.items.some((i) => i.key === p)),
                          })} />
                        <strong>{g.group}</strong>
                      </label>
                    </legend>
                {g.items.map(({ key, label }) => (
                  <label key={key} className="inline check">
                    <input type="checkbox" checked={roleForm.permissions.includes(key)}
                      onChange={() => setRoleForm({ ...roleForm, permissions: toggle(roleForm.permissions, key) })} />
                    {label}
                  </label>
                ))}
                  </fieldset>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}
    </Shell>
  );
}
