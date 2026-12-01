'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, Branch, Region, regionTree } from '../lib/api';
import SearchSelect, { BranchPicker } from './SearchSelect';

/** نطاق التقرير: المنطقة (تشمل التابعة) والملكية وشركة الامتياز والفرع */
export interface Scope { branchId: string; regionId: string; ownership: string; franchiseeId: string }
export const emptyScope: Scope = { branchId: '', regionId: '', ownership: '', franchiseeId: '' };

export function scopeQuery(s: Scope): Record<string, string> {
  return Object.fromEntries(Object.entries(s).filter(([, v]) => v));
}

/** فلاتر النطاق. المنطقة والملكية تظهران فقط عند وجود مناطق أو فروع امتياز. */
export default function ScopeFilters({ value, onChange, onBranches }: {
  value: Scope;
  onChange: (s: Scope) => void;
  onBranches?: (b: Branch[]) => void;
}) {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [regions, setRegions] = useState<Region[]>([]);
  useEffect(() => {
    api<Branch[]>('/admin/branches').then((b) => { setBranches(b); onBranches?.(b); }).catch(() => undefined);
    api<Region[]>('/admin/regions').then(setRegions).catch(() => undefined);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tree = useMemo(() => regionTree(regions), [regions]);
  const franchiseOpts = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of branches) if (b.franchisee) m.set(b.franchisee.id, b.franchisee.name);
    return [...m.entries()];
  }, [branches]);
  const regionIds = useMemo(() => {
    if (!value.regionId) return null;
    const ids = new Set([value.regionId]);
    for (let grew = true; grew;) {
      grew = false;
      for (const r of regions) if (r.parentId && ids.has(r.parentId) && !ids.has(r.id)) { ids.add(r.id); grew = true; }
    }
    return ids;
  }, [value.regionId, regions]);
  const branchOpts = branches.filter((b) => (!regionIds || (b.regionId && regionIds.has(b.regionId)))
    && (!value.ownership || b.ownership === value.ownership) && (!value.franchiseeId || b.franchiseeId === value.franchiseeId));
  const narrowed = !!(value.regionId || value.ownership || value.franchiseeId);
  const regionName = useMemo(() => new Map(regions.map((r) => [r.id, r.name])), [regions]);
  const groupOf = useCallback((b: Partial<Branch>) => (regions.length && b.regionId ? regionName.get(b.regionId) : undefined), [regions, regionName]);

  return (
    <>
      {regions.length > 0 && (
        <select value={value.regionId} onChange={(e) => onChange({ ...value, regionId: e.target.value, branchId: '' })} aria-label="المنطقة">
          <option value="">كل المناطق</option>
          {tree.map((r) => <option key={r.id} value={r.id}>{'  '.repeat(r.depth)}{r.name}</option>)}
        </select>
      )}
      {franchiseOpts.length > 0 && (
        <SearchSelect value={value.franchiseeId ? `F:${value.franchiseeId}` : value.ownership} ariaLabel="الملكية" minWidth={170}
          allLabel="المملوكة والامتياز"
          options={[
            { value: 'OWNED', label: 'المملوكة فقط' },
            { value: 'FRANCHISE', label: 'الامتياز فقط' },
            ...franchiseOpts.map(([id, name]) => ({ value: `F:${id}`, label: `امتياز: ${name}`, group: 'شركات الامتياز' })),
          ]}
          onChange={(v) => onChange(v.startsWith('F:')
            ? { ...value, ownership: 'FRANCHISE', franchiseeId: v.slice(2), branchId: '' }
            : { ...value, ownership: v, franchiseeId: '', branchId: '' })} />
      )}
      <BranchPicker branches={branchOpts} value={value.branchId} onChange={(v) => onChange({ ...value, branchId: v })}
        allLabel={narrowed ? `كل فروع النطاق (${branchOpts.length})` : 'كل الفروع'} groupOf={groupOf} minWidth={180} />
    </>
  );
}
