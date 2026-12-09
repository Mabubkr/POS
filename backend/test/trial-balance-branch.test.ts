/** SCRUM-6: ميزان فرع واحد يتوازن حتى مع تحويلات بين الفروع (بلا قاعدة بيانات) */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withInterBranchRow, type TbRow } from '../src/inventory/trial-balance';

const row = (account: string, debit: number, credit: number): TbRow => ({ account, name: account, debit, credit, balance: debit - credit });

describe('ميزان فرع واحد', () => {
  it('الفرع المستلم (جانب مدين فقط): يُضاف رصيد دائن في مخزون بالطريق ويتوازن', () => {
    const r = withInterBranchRow([row('1300', 5000, 0)]);
    assert.equal(r.totalDebit, r.totalCredit);
    const t = r.rows.find((x) => x.account === '1310')!;
    assert.deepEqual([t.debit, t.credit], [0, 5000]);
  });
  it('الفرع المرسل (جانب دائن فقط): يُضاف رصيد مدين', () => {
    const r = withInterBranchRow([row('1300', 0, 3200), row('5100', 3200, 0), row('4000', 0, 0)]);
    assert.equal(r.totalDebit, r.totalCredit);
    assert.equal(r.rows.find((x) => x.account === '1310')!.debit, 3200);
  });
  it('ميزان متوازن أصلًا لا يتغير ولا يُضاف له صف', () => {
    const rows = [row('1300', 100, 0), row('5100', 0, 100)];
    const r = withInterBranchRow(rows);
    assert.deepEqual(r.rows, rows);
    assert.equal(r.rows.length, 2);
  });
  it('صف 1310 موجود: يُدمج ولا يتكرر', () => {
    const r = withInterBranchRow([row('1300', 700, 0), row('1310', 0, 200)]);
    assert.equal(r.rows.filter((x) => x.account === '1310').length, 1);
    assert.equal(r.totalDebit, r.totalCredit);
  });
  it('فرعا تحويل معًا: مجموع الصفين المضافين صفر (الشركة متوازنة)', () => {
    const a = withInterBranchRow([row('1300', 0, 900)]);
    const b = withInterBranchRow([row('1300', 900, 0)]);
    const net = (x: typeof a) => x.rows.filter((r) => r.account === '1310').reduce((s, r) => s + r.balance, 0);
    assert.equal(net(a) + net(b), 0);
  });
});
