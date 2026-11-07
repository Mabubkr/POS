'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, Branch, loadPermissions, PermissionGroup, post, put, Role, User } from '../../lib/api';

interface UserForm {
  id?: string;
  name: string;
  email: string;
  password: string;
  pin: string;
  roleId: string;
  branchIds: string[];
  isActive: boolean;
  hasPin?: boolean;
  hasPassword?: boolean;
}
interface RoleForm { id?: string; name: string; permissions: string[] }

export default function UsersPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [perms, setPerms] = useState<Record<string, string>>({});
  const [groups, setGroups] = useState<PermissionGroup[]>([]);
  const [userForm, setUserForm] = useState<UserForm | null>(null);
  const [roleForm, setRoleForm] = useState<RoleForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
      setGroups(p.groups);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const branchName = (id: string) => branches.find((b) => b.id === id)?.name ?? '';

  async function submit(fn: () => Promise<unknown>, close: () => void) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      close();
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
    if (!f.branchIds.length) return setError('اختر فرعًا واحدًا على الأقل');
    if (!f.id && !f.pin && !f.password) return setError('أدخل رمز PIN للكاشير أو كلمة مرور للوحة التحكم');
    if (f.password && !f.email) return setError('كلمة المرور تحتاج بريدًا إلكترونيًا للدخول');
    const body = {
      name: f.name.trim(),
      email: f.email.trim() || undefined,
      password: f.password || undefined,
      pin: f.pin || undefined,
      roleId: f.roleId,
      branchIds: f.branchIds,
      isActive: f.isActive,
    };
    submit(() => (f.id ? put(`/admin/users/${f.id}`, body) : post('/admin/users', body)), () => setUserForm(null));
  }

  function saveRole() {
    const f = roleForm!;
    if (!f.name.trim()) return setError('اسم الدور مطلوب');
    const body = { name: f.name.trim(), permissions: f.permissions };
    submit(() => (f.id ? put(`/admin/roles/${f.id}`, body) : post('/admin/roles', body)), () => setRoleForm(null));
  }

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <Shell
      title="الموظفون والصلاحيات"
      actions={<>
        <button className="btn" onClick={() => setRoleForm({ name: '', permissions: ['orders.create', 'orders.pay', 'shift.open', 'shift.close'] })}>+ دور</button>
        <button className="btn primary" onClick={() => setUserForm({
          name: '', email: '', password: '', pin: '', roleId: roles[0]?.id ?? '', branchIds: branches.map((b) => b.id), isActive: true,
        })}>+ موظف</button>
      </>}
    >
      <ErrorBox error={userForm || roleForm ? null : error} />
      <div className="card">
        <table>
          <thead><tr><th>الاسم</th><th>الدور</th><th>الفروع</th><th>الدخول</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className={u.isActive ? '' : 'dim'}>
                <td><strong>{u.name}</strong>{u.email && <div className="muted small" dir="ltr">{u.email}</div>}</td>
                <td>{u.role.name}</td>
                <td className="small">{u.branchIds.map(branchName).join('، ')}</td>
                <td className="small">{[u.hasPin && 'PIN كاشير', u.hasPassword && 'لوحة التحكم'].filter(Boolean).join(' · ') || '—'}</td>
                <td>{u.isActive ? 'نشط' : 'موقوف'}</td>
                <td>
                  <button className="btn small" onClick={() => setUserForm({
                    id: u.id, name: u.name, email: u.email ?? '', password: '', pin: '', roleId: u.roleId,
                    branchIds: u.branchIds, isActive: u.isActive, hasPin: u.hasPin, hasPassword: u.hasPassword,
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
            <p className="muted small">{r._count?.users ?? 0} موظف</p>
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
            <label>الاسم *<input value={userForm.name} onChange={(e) => setUserForm({ ...userForm, name: e.target.value })} /></label>
            <label>الدور *
              <select value={userForm.roleId} onChange={(e) => setUserForm({ ...userForm, roleId: e.target.value })}>
                {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </label>
            <label>رمز PIN للكاشير (4–6 أرقام){userForm.hasPin && <span className="muted small"> — اتركه فارغًا لإبقاء الحالي</span>}
              <input inputMode="numeric" dir="ltr" maxLength={6} value={userForm.pin}
                onChange={(e) => setUserForm({ ...userForm, pin: e.target.value.replace(/\D/g, '') })} />
            </label>
            <div className="row-2">
              <label>البريد (للوحة التحكم)<input type="email" dir="ltr" value={userForm.email} onChange={(e) => setUserForm({ ...userForm, email: e.target.value })} /></label>
              <label>كلمة المرور{userForm.hasPassword && <span className="muted small"> — فارغ = بدون تغيير</span>}
                <input type="password" dir="ltr" value={userForm.password} onChange={(e) => setUserForm({ ...userForm, password: e.target.value })} />
              </label>
            </div>
            <div>
              <div className="label">الفروع التي يعمل بها</div>
              <div className="chips">
                {branches.map((b) => (
                  <label key={b.id} className={`chip ${userForm.branchIds.includes(b.id) ? 'on' : ''}`}>
                    <input type="checkbox" hidden checked={userForm.branchIds.includes(b.id)}
                      onChange={() => setUserForm({ ...userForm, branchIds: toggle(userForm.branchIds, b.id) })} />
                    {b.name}
                  </label>
                ))}
              </div>
            </div>
            <label className="inline check">
              <input type="checkbox" checked={userForm.isActive} onChange={(e) => setUserForm({ ...userForm, isActive: e.target.checked })} /> نشط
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
            <label>اسم الدور *<input value={roleForm.name} onChange={(e) => setRoleForm({ ...roleForm, name: e.target.value })} /></label>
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
