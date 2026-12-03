'use client';
import { Branch } from '../lib/api';
import { Win } from '../lib/paged';
import { BranchPicker } from './SearchSelect';

/** شريط الفترة والفرع فوق قوائم المستندات */
export function WindowBar({ win, onChange, branches, branchLabel = 'الفرع', noDates }: {
  win: Win; onChange: (w: Win) => void; branches?: Branch[]; branchLabel?: string; noDates?: boolean;
}) {
  return (
    <div className="row-inline no-print">
      {!noDates && <>
        <label>من<input type="date" value={win.from} max={win.to || undefined} onChange={(e) => onChange({ ...win, from: e.target.value })} /></label>
        <label>إلى<input type="date" value={win.to} min={win.from || undefined} onChange={(e) => onChange({ ...win, to: e.target.value })} /></label>
      </>}
      {branches && branches.length > 1 && (
        <label>{branchLabel}
          <BranchPicker branches={branches} value={win.branchId} allLabel="كل الفروع" ariaLabel={branchLabel} onChange={(branchId) => onChange({ ...win, branchId })} />
        </label>
      )}
    </div>
  );
}

/** «عرض المزيد» أسفل القائمة، مع العدد المعروض */
export function MoreRows({ shown, hasMore, loading, onMore }: { shown: number; hasMore: boolean; loading?: boolean; onMore: () => void }) {
  if (!hasMore && shown < 100) return null;
  return (
    <div className="row-inline no-print" style={{ justifyContent: 'center' }}>
      <span className="muted small">{shown.toLocaleString('en-US')} معروض</span>
      {hasMore && <button className="btn small" disabled={loading} onClick={onMore}>{loading ? 'جارٍ التحميل…' : 'عرض المزيد'}</button>}
    </div>
  );
}
