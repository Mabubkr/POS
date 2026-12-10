import { PrismaService } from '../prisma/prisma.service';
import { CSV_BOM, csvLine, halalasToSar } from '../common/csv';
import { Fx } from './fx';
import { ACCOUNTS } from './ledger';

export const JOURNAL_CSV_HEADER = [
  'رقم القيد', 'التاريخ', 'نوع المستند', 'مرجع المستند', 'البيان', 'رمز الحساب', 'اسم الحساب', 'مدين', 'دائن', 'الفرع', 'المورد', 'شركة الامتياز', 'الصنف',
];

const BATCH = 500;

/**
 * يكتب دفتر اليومية لفترة بصيغة CSV: سطر لكل بند قيد، وكل قيد بأسطره كاملة (يبقى متوازنًا).
 * - [branchId]: القيود التي لها بند في هذا الفرع (أو قيدها لهذا الفرع) تُصدَّر كاملة بكل أسطرها.
 * - الكتابة على دفعات بمؤشر: لا يُحمَّل كل الدفتر في الذاكرة مهما طالت الفترة.
 * - المبالغ بالريال بخانتين، مدين ودائن في عمودين، والترتيب بالتاريخ ثم وقت الإنشاء فثابت.
 */
export async function writeJournalCsv(
  prisma: PrismaService,
  write: (chunk: string) => Promise<void>,
  o: { companyId: string; from: Date; to: Date; branchId?: string },
) {
  const where = {
    companyId: o.companyId,
    date: { gte: o.from, lte: o.to },
    ...(o.branchId ? { OR: [{ branchId: o.branchId }, { lines: { some: { branchId: o.branchId } } }] } : {}),
  };
  const [branches] = await Promise.all([prisma.branch.findMany({ where: { companyId: o.companyId }, select: { id: true, name: true } })]);
  const branchName = new Map(branches.map((b) => [b.id, b.name]));

  await write(CSV_BOM + csvLine(JOURNAL_CSV_HEADER));
  let n = 0;
  let lines = 0;
  let debit = 0;
  let credit = 0;
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.journalEntry.findMany({
      where,
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: { lines: { orderBy: [{ debit: 'desc' }, { account: 'asc' }, { id: 'asc' }] } },
    });
    if (!rows.length) break;
    cursor = rows[rows.length - 1].id;

    const ids = (k: 'supplierId' | 'franchiseeId' | 'itemId') => [...new Set(rows.flatMap((e) => e.lines.map((l) => l[k])).filter((x): x is string => !!x))];
    const [suppliers, franchisees, items] = await Promise.all([
      prisma.supplier.findMany({ where: { companyId: o.companyId, id: { in: ids('supplierId') } }, select: { id: true, name: true } }),
      prisma.franchisee.findMany({ where: { companyId: o.companyId, id: { in: ids('franchiseeId') } }, select: { id: true, name: true } }),
      prisma.inventoryItem.findMany({ where: { companyId: o.companyId, id: { in: ids('itemId') } }, select: { id: true, name: true } }),
    ]);
    const sName = new Map(suppliers.map((x) => [x.id, x.name]));
    const fName = new Map(franchisees.map((x) => [x.id, x.name]));
    const iName = new Map(items.map((x) => [x.id, x.name]));

    let out = '';
    for (const e of rows) {
      n++;
      for (const l of e.lines) {
        const d = Fx.of(l.debit).round();
        const c = Fx.of(l.credit).round();
        debit += d;
        credit += c;
        lines++;
        out += csvLine([
          n, e.date.toISOString().slice(0, 10), e.refType, e.refId, e.memo, l.account, ACCOUNTS[l.account] ?? '',
          halalasToSar(d), halalasToSar(c),
          branchName.get(l.branchId ?? e.branchId ?? '') ?? '', l.supplierId ? sName.get(l.supplierId) ?? '' : '',
          l.franchiseeId ? fName.get(l.franchiseeId) ?? '' : '', l.itemId ? iName.get(l.itemId) ?? '' : '',
        ]);
      }
    }
    await write(out);
    if (rows.length < BATCH) break;
  }
  return { entries: n, lines, debit, credit };
}
