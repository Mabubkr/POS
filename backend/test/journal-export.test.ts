/**
 * تصدير دفتر اليومية CSV (للمحاسب أو الاستيراد في برنامج المحاسبة):
 * المحتوى والمبالغ والترميز، الاقتباس وحقن الصيغ، حدود الفترة، فلتر الفرع، عزل المنشآت، الصلاحيات، التدقيق، والحجم الكبير.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

/** يفك CSV بالاقتباس (RFC 4180) إلى صفوف */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\r') { /* مع \n */ }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

describe('تصدير دفتر اليومية', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let supplierId = '';
  const D = (n: number) => `2026-03-${String(n).padStart(2, '0')}`;
  const at = (ymd: string) => new Date(`${ymd}T00:00:00Z`);

  const get = async (path: string, headers: Record<string, string> = bearer(f.ownerToken)) => {
    const r = await fetch(c.base + path, { headers });
    // fetch().text() يحذف BOM تلقائيًا: نقرأ البايتات لنتحقق منه فعلًا
    const buf = new Uint8Array(await r.arrayBuffer());
    const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf).replace(/^\uFEFF/, '');
    return { s: r.status, h: r.headers, text, bom, rows: r.status === 200 ? parseCsv(text) : [] };
  };
  const x = (q: string, h?: Record<string, string>) => get(`/admin/inventory/reports/journal/export?${q}`, h);

  const entry = (fx: Fixture, date: string, memo: string, lines: { account: string; d?: number; c?: number; branchId?: string; supplierId?: string }[], extra: Record<string, unknown> = {}) =>
    c.prisma.journalEntry.create({
      data: {
        companyId: fx.companyId, branchId: fx.branchId, date: at(date), refType: 'PURCHASE_INVOICE', refId: randomUUID(), memo, ...extra,
        lines: { create: lines.map((l) => ({ account: l.account, debit: String(l.d ?? 0), credit: String(l.c ?? 0), branchId: l.branchId, supplierId: l.supplierId })) },
      },
    });

  const tokenFor = async (perms: string[], name: string, branchId?: string) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${name} ${f.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({
      data: { companyId: f.companyId, roleId: role.id, name, email: `${name}.${f.tag}@test.local`, passwordHash: 'x', ...(branchId ? { dataScope: 'BRANCHES' as const } : {}) },
    });
    if (branchId) await c.prisma.userBranch.create({ data: { userId: u.id, branchId } });
    return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    supplierId = (await c.prisma.supplier.create({ data: { companyId: f.companyId, name: `مورد "الأمل", للتجارة ${f.tag}` } })).id;
    // 5 مارس: فاتورة شراء 1150 (بيانها فيه فاصلة وعلامة اقتباس)
    await entry(f, D(5), `فاتورة "رقم 7", مورد`, [
      { account: '1300', d: 1000, branchId: f.branchId }, { account: '1410', d: 150, branchId: f.branchId }, { account: '2100', c: 1150, supplierId, branchId: f.branchId },
    ]);
    // 10 مارس: بيان بصيغة خبيثة
    await entry(f, D(10), '=HYPERLINK("http://evil.test","x")', [{ account: '5100', d: 500, branchId: f.branchId }, { account: '1300', c: 500, branchId: f.branchId }], { refType: 'SALE_COST' });
    // 10 مارس: تحويل بين الفرعين (بند لكل فرع)
    await entry(f, D(10), 'تحويل بين الفروع', [
      { account: '1310', d: 300, branchId: f.branchId }, { account: '1300', c: 300, branchId: f.branch2Id },
    ], { refType: 'TRANSFER' });
    // 12 مارس: قيد فرع 2 فقط
    await entry(f, D(12), 'هالك فرع 2', [{ account: '5200', d: 80, branchId: f.branch2Id }, { account: '1300', c: 80, branchId: f.branch2Id }], { branchId: f.branch2Id, refType: 'WASTE' });
    // خارج الفترة (فبراير وأبريل) ومنشأة أخرى
    await entry(f, '2026-02-28', 'قبل الفترة', [{ account: '1100', d: 1 }, { account: '3900', c: 1 }]);
    await entry(f, '2026-04-01', 'بعد الفترة', [{ account: '1100', d: 2 }, { account: '3900', c: 2 }]);
    await entry(other, D(6), `منشأة أخرى ${other.tag}`, [{ account: '1100', d: 999 }, { account: '3900', c: 999 }]);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.app.close();
  });

  it('E1: المحتوى: ترميز يفتح في Excel، رؤوس عربية، مبالغ بالريال، توازن، واسم المورد والحساب', async () => {
    const r = await x(`from=${D(1)}&to=${D(31)}`);
    assert.equal(r.s, 200);
    assert.match(r.h.get('content-type') ?? '', /text\/csv/);
    assert.match(r.h.get('content-disposition') ?? '', /attachment; filename="journal-2026-03-01_2026-03-31\.csv"/);
    assert.equal(r.h.get('cache-control'), 'no-store');
    assert.ok(r.bom, 'BOM لفتح العربية في Excel');
    assert.ok(r.text.includes('\r\n'), 'نهاية سطر CRLF');
    const [head, ...rows] = r.rows;
    assert.deepEqual(head.slice(0, 9), ['رقم القيد', 'التاريخ', 'نوع المستند', 'مرجع المستند', 'البيان', 'رمز الحساب', 'اسم الحساب', 'مدين', 'دائن']);
    assert.equal(rows.length, 3 + 2 + 2 + 2, 'أسطر القيود الأربعة داخل الفترة فقط');
    assert.ok(rows.every((x) => x.length === head.length), 'كل الصفوف بنفس عدد الأعمدة');
    // فاتورة الشراء: 10.00 + 1.50 مدين، 11.50 دائن للمورد
    const inv = rows.filter((x) => x[1] === D(5));
    assert.deepEqual(inv.map((x) => [x[5], x[6], x[7], x[8]]), [['1300', 'المخزون', '10.00', '0.00'], ['1410', 'ضريبة القيمة المضافة — مدخلات', '1.50', '0.00'], ['2100', 'الموردون', '0.00', '11.50']]);
    assert.equal(inv[2][10], `مورد "الأمل", للتجارة ${f.tag}`, 'اسم المورد بالاقتباس الصحيح');
    assert.equal(inv[0][9], (await c.prisma.branch.findUniqueOrThrow({ where: { id: f.branchId } })).name);
    // ترقيم القيد: 1..4 متصل بالتاريخ
    assert.deepEqual([...new Set(rows.map((x) => x[0]))], ['1', '2', '3', '4']);
    const sum = (i: number) => rows.reduce((s, x) => s + Math.round(Number(x[i]) * 100), 0);
    assert.equal(sum(7), sum(8), 'المدين = الدائن');
    assert.equal(sum(7), 1150 + 500 + 300 + 80);
  });

  it('E2: الاقتباس وحقن الصيغ: بيان فيه فاصلة وعلامة اقتباس يبقى سليمًا، وصيغة Excel تُعطَّل', async () => {
    const r = await x(`from=${D(1)}&to=${D(31)}`);
    const memos = new Set(r.rows.map((x) => x[4]));
    assert.ok(memos.has('فاتورة "رقم 7", مورد'), 'علامة الاقتباس والفاصلة محفوظتان');
    const evil = r.rows.find((x) => x[4].includes('HYPERLINK'))!;
    assert.ok(evil[4].startsWith("'="), `الصيغة تُعرض نصًا: ${evil[4]}`);
    assert.ok(![...memos].some((m) => /^[=+\-@]/.test(m)), 'لا خلية تبدأ بحرف صيغة');
  });

  it('E3: حدود الفترة: اليوم الأول والأخير داخلان، وما قبلها وبعدها وقيود منشأة أخرى خارجة', async () => {
    const a = await x(`from=${D(5)}&to=${D(5)}`);
    assert.equal(a.rows.length - 1, 3, 'يوم واحد: فاتورة الشراء فقط');
    const b = await x(`from=${D(5)}&to=${D(10)}`);
    assert.deepEqual([...new Set(b.rows.slice(1).map((x) => x[1]))], [D(5), D(10)]);
    const all = await x('from=2026-01-01&to=2026-12-31');
    const memos = all.rows.map((r) => r[4]);
    assert.ok(memos.includes('قبل الفترة') && memos.includes('بعد الفترة'));
    assert.ok(!memos.some((m) => m.includes(other.tag)), 'قيد منشأة أخرى لا يظهر');
    const empty = await x('from=2025-01-01&to=2025-01-31');
    assert.equal(empty.s, 200);
    assert.equal(empty.rows.length, 1, 'فترة بلا قيود: الرؤوس فقط');
  });

  it('E4: فلتر الفرع: قيود الفرع كاملة ومتوازنة، بما فيها التحويل الذي نصفه في فرع آخر', async () => {
    const r = await x(`from=${D(1)}&to=${D(31)}&branchId=${f.branch2Id}`);
    assert.equal(r.s, 200);
    const memos = [...new Set(r.rows.slice(1).map((x) => x[4]))].sort();
    assert.deepEqual(memos, ['تحويل بين الفروع', 'هالك فرع 2'].sort());
    const sum = (i: number) => r.rows.slice(1).reduce((s, x) => s + Math.round(Number(x[i]) * 100), 0);
    assert.equal(sum(7), sum(8), 'القيود كاملة فتبقى متوازنة');
    const transfer = r.rows.filter((x) => x[4] === 'تحويل بين الفروع');
    assert.equal(transfer.length, 2, 'بندا التحويل معًا');
  });

  it('E5: التحقق: الفترة إلزامية وصحيحة ومعقولة، والفرع من المنشأة', async () => {
    const bad = async (q: string, status: number) => assert.equal((await x(q)).s, status, q);
    await bad('', 400);
    await bad(`from=${D(1)}`, 400);
    await bad(`to=${D(1)}`, 400);
    await bad('from=2026-02-31&to=2026-03-31', 400);
    await bad('from=2026-13-01&to=2026-03-31', 400);
    await bad('from=abc&to=2026-03-31', 400);
    await bad('from=2026-03-31&to=2026-03-01', 400);
    await bad('from=2025-01-01&to=2026-03-31', 400); // أطول من سنة
    await bad(`from=${D(1)}&to=${D(31)}&branchId=not-a-uuid`, 400);
    await bad(`from=${D(1)}&to=${D(31)}&branchId=`, 400);
    await bad(`from=${D(1)}&to=${D(31)}&branchId=${other.branchId}`, 404);
    await bad(`from=${D(1)}&to=${D(31)}&branchId=${randomUUID()}`, 404);
    // سنة كاملة بالضبط مقبولة
    await bad('from=2026-01-01&to=2026-12-31', 200);
  });

  it('E6: الصلاحيات: بلا رمز 401، بلا صلاحية المخزون 403، ومشرف فرع واحد 403', async () => {
    assert.equal((await x(`from=${D(1)}&to=${D(31)}`, {})).s, 401);
    const none = await tokenFor(['orders.create'], 'بلا-مخزون');
    assert.equal((await x(`from=${D(1)}&to=${D(31)}`, none)).s, 403);
    const scoped = await tokenFor(['inventory.reports'], 'مشرف-فرع', f.branchId);
    assert.equal((await x(`from=${D(1)}&to=${D(31)}`, scoped)).s, 403, 'الدفتر على مستوى المنشأة للإدارة المركزية');
    const ok = await tokenFor(['inventory.reports'], 'محاسب');
    assert.equal((await x(`from=${D(1)}&to=${D(31)}`, ok)).s, 200);
  });

  it('E7: التصدير يُسجَّل في سجل التدقيق بالفترة وعدد القيود', async () => {
    // E6 صدّر قبله بمستخدم آخر (المحاسب)، والتسجيل يكتمل بعد الرد: ننتظر صفّ المالك تحديدًا لا «آخر صف»
    const where = { companyId: f.companyId, action: 'journal.export', userId: f.ownerId };
    const before = await c.prisma.auditLog.count({ where });
    await x(`from=${D(1)}&to=${D(31)}`);
    for (let i = 0; i < 50 && (await c.prisma.auditLog.count({ where })) <= before; i++) await new Promise((r) => setTimeout(r, 100));
    const row = await c.prisma.auditLog.findFirst({ where, orderBy: { createdAt: 'desc' } });
    assert.ok(row, 'سجل التدقيق');
    assert.equal(row.userId, f.ownerId);
    const m = row.meta as Record<string, unknown>;
    assert.deepEqual([m.from, m.to, m.entries, m.lines], [D(1), D(31), 4, 9]);
  });

  it('E8: دفتر كبير يُصدَّر كاملًا ومرتبًا (أكثر من دفعة قراءة)، بلا تكرار ولا فقد', async () => {
    const big = await seed(c.prisma);
    try {
      const N = 1230;
      const mk = (i: number) => ({ id: randomUUID(), companyId: big.companyId, branchId: big.branchId, date: at(`2026-05-${String((i % 28) + 1).padStart(2, '0')}`), refType: 'T', refId: randomUUID(), memo: `قيد ${i}` });
      const entries = Array.from({ length: N }, (_, i) => mk(i));
      await c.prisma.journalEntry.createMany({ data: entries });
      await c.prisma.journalLine.createMany({
        data: entries.flatMap((e, i) => [
          { entryId: e.id, account: '1100', debit: String(100 + i), credit: '0' },
          { entryId: e.id, account: '3900', debit: '0', credit: String(100 + i) },
        ]),
      });
      const r = await get('/admin/inventory/reports/journal/export?from=2026-05-01&to=2026-05-31', bearer(big.ownerToken));
      assert.equal(r.s, 200);
      const rows = r.rows.slice(1);
      assert.equal(rows.length, N * 2);
      assert.equal(new Set(rows.map((x) => x[0])).size, N, 'كل قيد برقم');
      assert.equal(new Set(rows.map((x) => x[4])).size, N, 'بلا تكرار');
      const dates = rows.map((x) => x[1]);
      assert.deepEqual(dates, [...dates].sort(), 'مرتب بالتاريخ');
      assert.deepEqual(rows.map((x) => Number(x[0])), [...rows.map((x) => Number(x[0]))].sort((a, b) => a - b), 'الأرقام متصاعدة');
    } finally {
      await cleanup(c.prisma, big).catch((e) => { console.log('CLEANUP-ERR', e.code, JSON.stringify(e.meta), String(e.message).slice(0, 800)); throw e; });
    }
  });
});
