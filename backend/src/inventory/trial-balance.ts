/** صف ميزان مراجعة بالهللة */
export interface TbRow {
  account: string;
  name: string;
  debit: number;
  credit: number;
  balance: number;
}

/** حساب التحويلات بين الفروع (مخزون بالطريق) */
export const INTER_BRANCH_ACCOUNT = '1310';
export const INTER_BRANCH_NAME = 'مخزون بالطريق (تحويلات)';

/**
 * ميزان فرع واحد: التحويل بين فرعين قيد واحد بجانبين في فرعين مختلفين، فيظهر في كل فرع جانب واحد منه.
 * نضيف الفرق على حساب «مخزون بالطريق» ليتوازن الميزان، ويبقى مجموع الفروع = ميزان الشركة.
 */
export function withInterBranchRow(rows: TbRow[]): { rows: TbRow[]; totalDebit: number; totalCredit: number } {
  const totalDebit = rows.reduce((s, r) => s + r.debit, 0);
  const totalCredit = rows.reduce((s, r) => s + r.credit, 0);
  const diff = totalDebit - totalCredit;
  if (diff === 0) return { rows, totalDebit, totalCredit };
  const add = { debit: diff < 0 ? -diff : 0, credit: diff > 0 ? diff : 0 };
  const out = [...rows];
  const i = out.findIndex((r) => r.account === INTER_BRANCH_ACCOUNT);
  if (i >= 0) {
    const r = out[i];
    const debit = r.debit + add.debit, credit = r.credit + add.credit;
    out[i] = { ...r, debit, credit, balance: debit - credit };
  } else {
    out.push({ account: INTER_BRANCH_ACCOUNT, name: INTER_BRANCH_NAME, ...add, balance: add.debit - add.credit });
    out.sort((a, b) => a.account.localeCompare(b.account));
  }
  return { rows: out, totalDebit: totalDebit + add.debit, totalCredit: totalCredit + add.credit };
}
