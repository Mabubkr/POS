import { checkCode, ITEM_PREFIX, keepCode, nextCode } from '../org/codes';
import { guardLastAdmin } from '../org/admin-guard';
import { resetOwnership } from '../org/ownership';
import { Body, Controller, Post, Query, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsObject } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AlsoRequire, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { hashPassword } from '../auth/crypto';
import { forgetUser } from '../auth/access';
import { forgetScope } from '../auth/scope';
import { assertPinFree, assertPinStrength, pinData, refreshPinKeys } from '../auth/pin';
import { PERMISSIONS, normalizePermissions } from '../auth/permissions';
import { assertEmailFree, assertGrantable } from './org.controller';
import { importSales } from './sales-import';

/**
 * استيراد دفعة واحدة من ملف Excel (تحوّله لوحة التحكم إلى صفوف JSON بمفاتيح ثابتة).
 * كل صف يُعالَج مستقلًا: الصفوف الصحيحة تُحفظ، والخاطئة تُرجع مع سببها ورقم سطرها.
 * إن وُجد سجل بنفس المفتاح (الاسم أو SKU أو البريد) يُحدَّث بدل تكراره.
 */

type Row = Record<string, unknown>;
interface RowResult { row: number; status: 'created' | 'updated' | 'error'; message?: string }

class ImportDto {
  @IsArray() @ArrayMaxSize(5000) @IsObject({ each: true }) rows: Row[];
}

class RowError extends Error {}

// ───── تحويل القيم ─────
const str = (v: unknown) => (v == null ? '' : String(v).trim());
const opt = (v: unknown) => str(v) || undefined;
const req = (v: unknown, label: string) => {
  const s = str(v);
  if (!s) throw new RowError(`${label} مطلوب`);
  return s;
};
const bool = (v: unknown, dflt = true) => {
  const s = str(v).toLowerCase();
  if (!s) return dflt;
  if (['نعم', 'yes', 'y', '1', 'true', 'نشط', 'متاح'].includes(s)) return true;
  if (['لا', 'no', 'n', '0', 'false', 'موقوف'].includes(s)) return false;
  throw new RowError(`قيمة غير مفهومة "${str(v)}" — استخدم نعم أو لا`);
};
/** العمود موجود وفيه قيمة؟ الغائب يعني «لا تغيّر» لا «صفر» */
const has = (v: unknown) => str(v) !== '';
const MAX_INT = 2_000_000_000;
/** حد الكميات العشرية (الأعمدة Decimal(18,4)) بهامش أمان */
const MAX_QTY = 1_000_000_000;
const int = (v: unknown, label: string, dflt?: number) => {
  const s = str(v);
  if (!s) {
    if (dflt === undefined) throw new RowError(`${label} مطلوب`);
    return dflt;
  }
  const n = Number(s);
  if (!Number.isInteger(n)) throw new RowError(`${label} يجب أن يكون رقمًا صحيحًا`);
  if (Math.abs(n) > MAX_INT) throw new RowError(`${label} كبير جدًا`);
  return n;
};
/** ريال → هللة */
const money = (v: unknown, label: string, required = true) => {
  const s = str(v).replace(/,/g, '');
  if (!s) {
    if (required) throw new RowError(`${label} مطلوب`);
    return 0;
  }
  const n = Number(s);
  if (!isFinite(n) || n < 0) throw new RowError(`${label} غير صحيح`);
  if (n * 100 > MAX_INT) throw new RowError(`${label} كبير جدًا`);
  return Math.round(n * 100);
};
const list = (v: unknown) => str(v).split(/[|،,]/).map((x) => x.trim()).filter(Boolean);
const digits = (v: unknown, len: number, label: string) => {
  const s = str(v);
  if (s && !new RegExp(`^\\d{${len}}$`).test(s)) throw new RowError(`${label} يجب أن يكون ${len} أرقام`);
  return s || undefined;
};

@Controller('admin/import')
@UseGuards(AdminAuthGuard)
@AlsoRequire('import.data')
export class ImportController {
  constructor(private readonly prisma: PrismaService) {}

  /** ينفّذ الدالة لكل صف ويجمع النتائج. رقم السطر = رقمه في Excel (العناوين في السطر 1) */
  private async each(rows: Row[], fn: (r: Row) => Promise<'created' | 'updated'>) {
    const results: RowResult[] = [];
    for (let i = 0; i < rows.length; i++) {
      try {
        results.push({ row: i + 2, status: await fn(rows[i]) });
      } catch (e) {
        const msg = e instanceof RowError ? e.message : `خطأ غير متوقع: ${(e as Error).message}`;
        results.push({ row: i + 2, status: 'error', message: msg });
      }
    }
    return {
      created: results.filter((r) => r.status === 'created').length,
      updated: results.filter((r) => r.status === 'updated').length,
      errors: results.filter((r) => r.status === 'error'),
    };
  }

  // ───────────── الفروع ─────────────
  /**
   * المبيعات التاريخية من النظام السابق: سطر لكل صنف، تُجمع الفواتير برقمها. الملف الكبير يُرسل على دفعات
   * (الفاتورة لا تنقسم بين دفعتين)، وإعادة الإرسال لا تكرر المستورد.
   */
  @Post('sales')
  @RequirePermission('import.data')
  sales(@CurrentAdmin() a: AdminContext, @Body() dto: ImportDto, @Query('taxInclusive') taxInclusive?: string) {
    return importSales(this.prisma, a.companyId, a.branchIds ?? null, dto.rows, taxInclusive !== '0');
  }

  @Post('branches')
  @RequirePermission('org.branches')
  async branches(@CurrentAdmin() a: AdminContext, @Body() dto: ImportDto) {
    const company = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { maxBranches: true } });
    let active = await this.prisma.branch.count({ where: { companyId: a.companyId, isActive: true } });
    const full = () => company.maxBranches != null && active >= company.maxBranches;
    const limitMsg = `وصلت للحد الأقصى من الفروع في باقتك (${company.maxBranches}) — تواصل مع مزوّد النظام للترقية`;
    return this.each(dto.rows, async (r) => {
      const name = req(r.name, 'اسم الفرع');
      const data = {
        nameEn: opt(r.nameEn), city: opt(r.city), district: opt(r.district), street: opt(r.street),
        buildingNumber: digits(r.buildingNumber, 4, 'رقم المبنى'), postalCode: digits(r.postalCode, 5, 'الرمز البريدي'),
        address: opt(r.address),
      };
      // التفعيل يتغير فقط إن ذُكر في الملف (الفرع المغلق لا يُعاد تشغيله بسطر عنوان)
      const wantActive = has(r.isActive) ? bool(r.isActive) : undefined;
      const existing = await this.prisma.branch.findFirst({ where: { companyId: a.companyId, name } });
      if (existing) {
        if (a.branchIds && !a.branchIds.includes(existing.id)) throw new RowError('الفرع خارج نطاق صلاحياتك');
        if (wantActive && !existing.isActive && full()) throw new RowError(limitMsg);
        const status = wantActive === undefined ? undefined : wantActive ? (existing.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE') : 'CLOSED';
        await this.prisma.branch.update({ where: { id: existing.id }, data: { ...data, ...(wantActive === undefined ? {} : { isActive: wantActive, status }) } });
        if (wantActive !== undefined && wantActive !== existing.isActive) active += wantActive ? 1 : -1;
        return 'updated';
      }
      const isActive = wantActive ?? true;
      if (isActive && full()) throw new RowError(limitMsg);
      await this.prisma.$transaction(async (tx) => {
        const b = await tx.branch.create({ data: { ...data, name, companyId: a.companyId, isActive, status: isActive ? 'ACTIVE' : 'CLOSED' } });
        await resetOwnership(tx, a.companyId, b.id, b.ownership, b.franchiseeId);
      });
      if (isActive) active++;
      return 'created';
    });
  }

  // ───────────── التصنيفات ─────────────
  @Post('categories')
  @RequirePermission('menu.categories')
  categories(@CurrentAdmin() a: AdminContext, @Body() dto: ImportDto) {
    return this.each(dto.rows, async (r) => {
      const name = req(r.name, 'اسم التصنيف');
      const color = opt(r.color);
      if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) throw new RowError('اللون بصيغة #RRGGBB مثل #0F766E');
      const data = {
        nameEn: opt(r.nameEn), color,
        ...(has(r.sortOrder) ? { sortOrder: int(r.sortOrder, 'الترتيب') } : {}),
        ...(has(r.isActive) ? { isActive: bool(r.isActive) } : {}),
      };
      const existing = await this.prisma.category.findFirst({ where: { companyId: a.companyId, name } });
      if (existing) {
        await this.prisma.category.update({ where: { id: existing.id }, data });
        return 'updated';
      }
      await this.prisma.category.create({ data: { sortOrder: 0, isActive: true, ...data, name, companyId: a.companyId } });
      return 'created';
    });
  }

  // ───────────── الإضافات: كل سطر = خيار واحد داخل مجموعة ─────────────
  @Post('modifiers')
  @RequirePermission('menu.modifiers')
  modifiers(@CurrentAdmin() a: AdminContext, @Body() dto: ImportDto) {
    return this.each(dto.rows, async (r) => {
      const groupName = req(r.group, 'اسم المجموعة');
      const optionName = req(r.option, 'اسم الخيار');
      let group = await this.prisma.modifierGroup.findFirst({ where: { companyId: a.companyId, name: groupName } });
      // الحد الذي لم يُذكر يبقى كما في المجموعة الموجودة (الافتراضي 0 و1 للمجموعة الجديدة)
      const min = has(r.minSelect) ? int(r.minSelect, 'أقل اختيار') : group?.minSelect ?? 0;
      const max = has(r.maxSelect) ? int(r.maxSelect, 'أكثر اختيار') : group?.maxSelect ?? 1;
      if (max < 1 || min < 0 || min > max) throw new RowError('أقل/أكثر عدد اختيارات غير منطقي');
      if (!group) {
        group = await this.prisma.modifierGroup.create({
          data: { companyId: a.companyId, name: groupName, nameEn: opt(r.groupEn), minSelect: min, maxSelect: max },
        });
      } else if (str(r.minSelect) || str(r.maxSelect)) {
        await this.prisma.modifierGroup.update({ where: { id: group.id }, data: { minSelect: min, maxSelect: max } });
      }
      const data = {
        nameEn: opt(r.optionEn),
        ...(has(r.price) ? { price: money(r.price, 'السعر') } : {}),
        ...(has(r.isActive) ? { isActive: bool(r.isActive) } : {}),
      };
      const existing = await this.prisma.modifier.findFirst({ where: { groupId: group.id, name: optionName } });
      if (existing) {
        await this.prisma.modifier.update({ where: { id: existing.id }, data });
        return 'updated';
      }
      await this.prisma.modifier.create({ data: { price: 0, isActive: true, ...data, name: optionName, groupId: group.id } });
      return 'created';
    });
  }

  // ───────────── المنتجات ─────────────
  @Post('products')
  @RequirePermission('menu.products')
  products(@CurrentAdmin() a: AdminContext, @Body() dto: ImportDto) {
    const categoryCache = new Map<string, string>();
    return this.each(dto.rows, async (r) => {
      const name = req(r.name, 'اسم المنتج');
      const catName = req(r.category, 'التصنيف');
      const price = money(r.price, 'السعر');
      const sku = opt(r.sku)?.toUpperCase();

      // التصنيف غير الموجود يُنشأ تلقائيًا
      let categoryId = categoryCache.get(catName);
      if (!categoryId) {
        const cat = (await this.prisma.category.findFirst({ where: { companyId: a.companyId, name: catName } }))
          ?? (await this.prisma.category.create({ data: { companyId: a.companyId, name: catName } }));
        categoryId = cat.id;
        categoryCache.set(catName, categoryId);
      }

      const groupNames = list(r.modifierGroups);
      const groups = groupNames.length
        ? await this.prisma.modifierGroup.findMany({ where: { companyId: a.companyId, name: { in: groupNames } } })
        : [];
      const missing = groupNames.filter((g) => !groups.some((x) => x.name === g));
      if (missing.length) throw new RowError(`مجموعات إضافات غير موجودة: ${missing.join('، ')} — استوردها أولًا`);
      const groupIds = groupNames.map((g) => groups.find((x) => x.name === g)!.id);

      const data = {
        categoryId, name, price, shortName: opt(r.shortName), sapCode: opt(r.sapCode),
        nameEn: opt(r.nameEn), description: opt(r.description), kitchenStation: opt(r.kitchenStation),
        ...(has(r.sortOrder) ? { sortOrder: int(r.sortOrder, 'الترتيب') } : {}),
        ...(has(r.isActive) ? { isActive: bool(r.isActive) } : {}),
      };
      const existing = await this.prisma.product.findFirst({
        where: { companyId: a.companyId, ...(sku ? { sku } : { name }) },
      });
      if (existing) {
        await this.prisma.$transaction([
          this.prisma.product.update({ where: { id: existing.id }, data: { ...data, ...(existing.sku ? {} : { sku: sku?.toUpperCase() ?? null }) } }),
          ...(str(r.modifierGroups)
            ? [
                this.prisma.productModifierGroup.deleteMany({ where: { productId: existing.id } }),
                this.prisma.productModifierGroup.createMany({
                  data: groupIds.map((groupId, i) => ({ productId: existing.id, groupId, sortOrder: i })),
                }),
              ]
            : []),
        ]);
        return 'updated';
      }
      const code = sku?.toUpperCase() ?? await nextCode(this.prisma, a.companyId, 'FG',
        async (c) => (await this.prisma.product.count({ where: { companyId: a.companyId, sku: c } })) > 0);
      await this.prisma.product.create({
        data: {
          sortOrder: 0, isActive: true,
          ...data,
          sku: code,
          companyId: a.companyId,
          modifierGroups: { create: groupIds.map((groupId, i) => ({ groupId, sortOrder: i })) },
        },
      });
      return 'created';
    });
  }

  // ───────────── أصناف المخزون ─────────────
  @Post('inventoryItems')
  @RequirePermission('inventory.items')
  inventoryItems(@CurrentAdmin() a: AdminContext, @Body() dto: ImportDto) {
    return this.each(dto.rows, async (r) => {
      const name = req(r.name, 'اسم الصنف');
      const baseUnit = req(r.baseUnit, 'الوحدة الأساسية');
      const t = str(r.type);
      const type = itemType(t);
      if (!type) throw new RowError('النوع: خام، تغليف، مُحضّر أو جاهز (RM / PK / SF / RD)');
      const purchaseUnit = opt(r.purchaseUnit);
      const factor = str(r.purchaseFactor);
      if (purchaseUnit && !(Number(factor) > 0)) throw new RowError('معامل التحويل مطلوب مع وحدة الشراء');
      const reorder = str(r.reorderLevel);
      if (reorder && !(Number(reorder) >= 0)) throw new RowError('حد إعادة الطلب غير صحيح');
      const storageUnit = opt(r.storageUnit);
      const sFactor = str(r.storageFactor);
      if (storageUnit && !(Number(sFactor) > 0)) throw new RowError('معامل التحويل مطلوب مع وحدة التخزين');
      // أكواد النظام القديم (فودكس/ساب) تُقبل كما هي عند الترحيل؛ الفارغ يأخذ كودًا تلقائيًا
      const sku = opt(r.sku)?.toUpperCase();
      // الصلاحية بالأيام ومصدر التوريد: الفارغ يُبقي القيمة الحالية (أو الافتراضي لصنف جديد)
      const shelf = str(r.shelfLifeDays);
      if (shelf && !(Number.isInteger(Number(shelf)) && Number(shelf) > 0)) throw new RowError('الصلاحية بالأيام رقم صحيح أكبر من صفر');
      const sm = str(r.supplyMode).toLowerCase();
      const supplyMode = !sm ? undefined
        : ['المستودع', 'مستودع', 'warehouse'].includes(sm) ? 'WAREHOUSE'
          : ['المورد', 'المورّد', 'مورد', 'مورّد', 'supplier'].includes(sm) ? 'SUPPLIER' : null;
      if (supplyMode === null) throw new RowError('مصدر التوريد: المستودع أو المورّد');
      // الأعمدة الاختيارية الفارغة تُبقي القيمة الحالية عند التحديث (الوحدات والمعاملات وحد الطلب والتفعيل)
      const data = {
        ...(shelf ? { shelfLifeDays: Number(shelf) } : {}), ...(supplyMode ? { supplyMode } : {}),
        name, nameEn: opt(r.nameEn), type, group: opt(r.group), baseUnit,
        ...(purchaseUnit ? { purchaseUnit, purchaseFactor: factor } : {}),
        ...(storageUnit ? { storageUnit, storageFactor: sFactor } : {}),
        ...(has(r.sapCode) ? { sapCode: opt(r.sapCode) } : {}),
        ...(reorder ? { reorderLevel: reorder } : {}),
        ...(has(r.isActive) ? { isActive: bool(r.isActive) } : {}),
      };
      const existing = await this.prisma.inventoryItem.findFirst({ where: { companyId: a.companyId, ...(sku ? { sku } : { name }) } });
      if (existing) {
        if (existing.baseUnit !== baseUnit && (await this.prisma.stockMovement.count({ where: { itemId: existing.id } }))) {
          throw new RowError('لا يمكن تغيير الوحدة الأساسية لصنف له حركات');
        }
        if (existing.type !== type && (await this.prisma.stockMovement.count({ where: { itemId: existing.id } }))) {
          throw new RowError('لا يمكن تغيير نوع صنف له حركات');
        }
        await this.prisma.inventoryItem.update({ where: { id: existing.id }, data: { ...data, ...(existing.sku ? {} : { sku: sku ?? null }) } });
        return 'updated';
      }
      const code = sku ?? await nextCode(this.prisma, a.companyId, ITEM_PREFIX[type],
        async (c) => (await this.prisma.inventoryItem.count({ where: { companyId: a.companyId, sku: c } })) > 0);
      await this.prisma.inventoryItem.create({
        data: { purchaseUnit: null, purchaseFactor: '1', storageUnit: null, storageFactor: '1', sapCode: null, reorderLevel: null, isActive: true, ...data, sku: code, companyId: a.companyId },
      });
      return 'created';
    });
  }

  // ───────────── الوصفات ─────────────
  /**
   * كل سطر = مكوّن واحد في وصفة منتج. المكوّن الموجود في وصفة المنتج يُحدَّث، والجديد يُضاف (لا يُحذف ما لم يرد في الملف).
   * البدائل (بديل 1..3) إن وُجدت في السطر تحلّ محل بدائل ذلك المكوّن بالترتيب، وإن تُركت فارغة تبقى بدائله كما هي.
   */
  @Post('recipes')
  @RequirePermission('recipes.manage')
  recipes(@CurrentAdmin() a: AdminContext, @Body() dto: ImportDto) {
    const findItem = async (key: string, label: string) => {
      const it = await this.prisma.inventoryItem.findFirst({ where: { companyId: a.companyId, OR: [{ sku: key.toUpperCase() }, { name: key }] }, select: { id: true } });
      if (!it) throw new RowError(`${label} "${key}" غير موجود في أصناف المخزون`);
      return it.id;
    };
    const positive = (v: unknown, label: string) => {
      const n = Number(str(v).replace(/,/g, ''));
      if (!(n > 0) || !isFinite(n)) throw new RowError(`${label} يجب أن تكون رقمًا أكبر من صفر`);
      if (n > MAX_QTY) throw new RowError(`${label} كبيرة جدًا (الحد الأقصى ${MAX_QTY.toLocaleString('en')})`);
      return n;
    };
    return this.each(dto.rows, async (r) => {
      const productKey = req(r.product, 'المنتج');
      const itemKey = req(r.item, 'المكوّن');
      const qty = positive(r.quantity, 'الكمية');
      const lossRaw = str(r.lossPct).replace(/,/g, '');
      const loss = lossRaw ? Number(lossRaw) : null;
      if (loss != null && !(loss >= 0 && loss <= 1000)) throw new RowError('نسبة الهدر بين 0 و1000');
      const products = await this.prisma.product.findMany({ where: { companyId: a.companyId, OR: [{ sku: productKey }, { name: productKey }] }, select: { id: true, sku: true }, take: 3 });
      if (!products.length) throw new RowError(`المنتج "${productKey}" غير موجود`);
      const bySku = products.filter((p) => p.sku === productKey);
      const product = bySku.length === 1 ? bySku[0] : products.length === 1 ? products[0] : null;
      if (!product) throw new RowError(`"${productKey}" يطابق أكثر من منتج — استخدم SKU`);
      const itemId = await findItem(itemKey, 'المكوّن');

      const subs: { itemId: string; quantity: number }[] = [];
      for (const n of [1, 2, 3]) {
        const key = str(r[`sub${n}`]);
        if (!key) continue;
        const id = await findItem(key, `البديل ${n}`);
        if (id === itemId) throw new RowError(`البديل ${n} هو المكوّن نفسه`);
        if (subs.some((s) => s.itemId === id)) throw new RowError(`البديل ${n} مكرر`);
        subs.push({ itemId: id, quantity: str(r[`sub${n}Qty`]) ? positive(r[`sub${n}Qty`], `كمية البديل ${n}`) : qty });
      }

      const existing = await this.prisma.recipeLine.findUnique({ where: { productId_itemId: { productId: product.id, itemId } } });
      const line = existing
        ? await this.prisma.recipeLine.update({ where: { id: existing.id }, data: { quantity: qty.toFixed(4), ...(loss != null ? { lossPct: loss.toFixed(3) } : {}) } })
        : await this.prisma.recipeLine.create({ data: { productId: product.id, itemId, quantity: qty.toFixed(4), lossPct: (loss ?? 0).toFixed(3) } });
      if (subs.length) {
        await this.prisma.$transaction([
          this.prisma.recipeSubstitute.deleteMany({ where: { recipeLineId: line.id } }),
          this.prisma.recipeSubstitute.createMany({ data: subs.map((s, k) => ({ recipeLineId: line.id, itemId: s.itemId, quantity: s.quantity.toFixed(4), priority: k + 1 })) }),
        ]);
      }
      return existing ? 'updated' : 'created';
    });
  }

  // ───────────── مستويات الفروع (أدنى/أعلى) ─────────────
  /** سطر لكل فرع وصنف. الحدّان فارغان = حذف المستوى. تُورَّد من المستودع فقط (الصنف الذي يورّده المورّد مباشرة بلا مستوى) */
  @Post('parLevels')
  @RequirePermission('supply.settings')
  parLevels(@CurrentAdmin() a: AdminContext, @Body() dto: ImportDto) {
    return this.each(dto.rows, async (r) => {
      const branchName = req(r.branch, 'الفرع');
      const itemKey = req(r.item, 'الصنف');
      const branch = await this.prisma.branch.findFirst({ where: { companyId: a.companyId, name: branchName }, select: { id: true } });
      if (!branch) throw new RowError(`الفرع "${branchName}" غير موجود`);
      // المشرف المحدود بفروع لا يغيّر مستويات فرع خارج نطاقه
      if (a.branchIds && !a.branchIds.includes(branch.id)) throw new RowError(`الفرع "${branchName}" خارج نطاق صلاحيتك`);
      const item = await this.prisma.inventoryItem.findFirst({
        where: { companyId: a.companyId, OR: [{ sku: itemKey.toUpperCase() }, { name: itemKey }] }, select: { id: true, supplyMode: true },
      });
      if (!item) throw new RowError(`الصنف "${itemKey}" غير موجود في أصناف المخزون`);
      if (item.supplyMode !== 'WAREHOUSE') throw new RowError(`"${itemKey}" يورّده المورّد مباشرة للفروع فلا مستوى له`);
      const where = { branchId_itemId: { branchId: branch.id, itemId: item.id } };
      const existing = await this.prisma.parLevel.findUnique({ where });
      const minRaw = str(r.minQty).replace(/,/g, ''), maxRaw = str(r.maxQty).replace(/,/g, '');
      if (!minRaw && !maxRaw) {
        if (existing) await this.prisma.parLevel.delete({ where });
        return 'updated';
      }
      const min = Number(minRaw), max = Number(maxRaw);
      if (!minRaw || !maxRaw || !(min >= 0) || !(max > 0) || !isFinite(min) || !isFinite(max)) throw new RowError('الحد الأدنى والأعلى مطلوبان (أرقام)');
      if (max < min) throw new RowError('الحد الأعلى يجب أن يكون أكبر من الأدنى أو مساويًا له');
      if (max > MAX_QTY) throw new RowError(`الحد الأعلى كبير جدًا (الحد الأقصى ${MAX_QTY.toLocaleString('en')})`);
      const data = { minQty: min.toFixed(4), maxQty: max.toFixed(4) };
      await this.prisma.parLevel.upsert({ where, create: { companyId: a.companyId, branchId: branch.id, itemId: item.id, ...data }, update: data });
      return existing ? 'updated' : 'created';
    });
  }

  // ───────────── الموردون ─────────────
  @Post('suppliers')
  @RequirePermission('inventory.suppliers')
  suppliers(@CurrentAdmin() a: AdminContext, @Body() dto: ImportDto) {
    return this.each(dto.rows, async (r) => {
      const name = req(r.name, 'اسم المورد');
      const email = opt(r.email);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new RowError('البريد الإلكتروني غير صحيح');
      const terms = has(r.paymentTermsDays) ? int(r.paymentTermsDays, 'مدة السداد') : undefined;
      if (terms !== undefined && (terms < 0 || terms > 3650)) throw new RowError('مدة السداد بين 0 و3650 يومًا');
      const data = {
        vatNumber: opt(r.vatNumber), crNumber: opt(r.crNumber), phone: opt(r.phone), email,
        address: opt(r.address),
        ...(terms !== undefined ? { paymentTermsDays: terms } : {}),
        ...(has(r.isActive) ? { isActive: bool(r.isActive) } : {}),
      };
      const existing = await this.prisma.supplier.findFirst({ where: { companyId: a.companyId, name } });
      if (existing) {
        await this.prisma.supplier.update({ where: { id: existing.id }, data });
        return 'updated';
      }
      await this.prisma.supplier.create({ data: { paymentTermsDays: 0, isActive: true, ...data, name, companyId: a.companyId } });
      return 'created';
    });
  }

  // ───────────── الأدوار ─────────────
  @Post('roles')
  @RequirePermission('org.users')
  roles(@CurrentAdmin() a: AdminContext, @Body() dto: ImportDto) {
    // تُقبل الصلاحية بمفتاحها (orders.void) أو اسمها العربي (إلغاء طلب) أو "الكل"
    const byLabel = new Map(Object.entries(PERMISSIONS).map(([k, v]) => [v, k]));
    return this.each(dto.rows, async (r) => {
      const name = req(r.name, 'اسم الدور');
      const permissions = list(r.permissions).map((p) => {
        if (p === '*' || p === 'الكل' || p === 'كل الصلاحيات') return '*';
        if (p in PERMISSIONS) return p;
        const k = byLabel.get(p);
        if (!k) throw new RowError(`صلاحية غير معروفة: ${p}`);
        return k;
      });
      const perms = normalizePermissions(permissions);
      const existing = await this.prisma.role.findFirst({ where: { companyId: a.companyId, name } });
      // منع تصعيد الصلاحيات (كما في شاشة الأدوار)
      await asRow(async () => {
        if (existing) assertGrantable(a, existing.permissions, `الدور "${name}" فيه صلاحيات لا تملكها، فلا يمكنك تعديله`);
        assertGrantable(a, perms);
      });
      if (existing) {
        // سطر بلا عمود الصلاحيات لا يمسحها (الغائب = بلا تغيير)
        if (!has(r.permissions)) return 'updated';
        await asRow(() => this.prisma.$transaction(async (tx) => {
          await guardLastAdmin(tx, a.companyId, { role: { id: existing.id, permissions: perms } });
          await tx.role.update({ where: { id: existing.id }, data: { permissions: perms } });
        }));
        // الصلاحيات الجديدة تسري فورًا على جلسات أصحاب الدور (مثل شاشة الأدوار)
        (await this.prisma.user.findMany({ where: { roleId: existing.id }, select: { id: true } })).forEach((u) => forgetUser(u.id));
        return 'updated';
      }
      await this.prisma.role.create({ data: { companyId: a.companyId, name, permissions: perms } });
      return 'created';
    });
  }

  // ───────────── الموظفون ─────────────
  @Post('users')
  @RequirePermission('org.users')
  users(@CurrentAdmin() a: AdminContext, @Body() dto: ImportDto) {
    return this.each(dto.rows, async (r) => {
      const name = req(r.name, 'اسم الموظف');
      const roleName = req(r.role, 'الدور');
      const role = await this.prisma.role.findFirst({ where: { companyId: a.companyId, name: roleName } });
      if (!role) throw new RowError(`الدور "${roleName}" غير موجود — استورد الأدوار أولًا`);

      const branchNames = list(r.branches);
      const allBranches = await this.prisma.branch.findMany({ where: { companyId: a.companyId } });
      const branchIds = branchNames.includes('الكل')
        ? allBranches.map((b) => b.id)
        : branchNames.map((n) => {
            const b = allBranches.find((x) => x.name === n);
            if (!b) throw new RowError(`الفرع "${n}" غير موجود`);
            return b.id;
          });
      if (!branchIds.length) throw new RowError('الفروع مطلوبة (أو اكتب: الكل)');

      const pin = str(r.pin);
      if (pin && !/^\d{4,6}$/.test(pin)) throw new RowError('PIN من 4 إلى 6 أرقام');
      const email = opt(r.email)?.toLowerCase();
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new RowError('البريد غير صحيح');
      const password = str(r.password);
      if (password && password.length < 8) throw new RowError('كلمة المرور 8 أحرف على الأقل');
      if (password && !email) throw new RowError('كلمة المرور تحتاج بريدًا إلكترونيًا');
      // التفعيل يتغير فقط إن ذُكر في الملف: الموظف الموقوف لا يعود بسطر بلا عمود «نشط»
      const wantActive = has(r.isActive) ? bool(r.isActive) : undefined;
      // كود الموظف (EMP-0001): مفتاح المطابقة الأوضح، خصوصًا لكاشير PIN بلا بريد
      let sentCode: string | undefined;
      if (has(r.code)) {
        try { sentCode = checkCode(String(r.code), 'EMP'); } catch (e) { throw new RowError((e as Error).message); }
      }

      const include = { role: { select: { permissions: true } } };
      let existing = sentCode
        ? await this.prisma.user.findFirst({ where: { companyId: a.companyId, isSystem: false, code: sentCode }, include })
        : null;
      if (!existing && (email || !sentCode)) {
        // المطابقة بالاسم وحده لا تُقبل إن تكرر الاسم: لا نعدّل الشخص الخطأ
        if (!email && (await this.prisma.user.count({ where: { companyId: a.companyId, isSystem: false, name } })) > 1) {
          throw new RowError(`يوجد أكثر من موظف باسم «${name}» — حدّد الموظف بالبريد أو بكود الموظف`);
        }
        existing = await this.prisma.user.findFirst({ where: { companyId: a.companyId, isSystem: false, ...(email ? { email } : { name }) }, include });
      }
      // منع تصعيد الصلاحيات وحماية الحسابات الأعلى (المالك مثلًا) وتفرّد البريد بين المنشآت
      await asRow(async () => {
        assertGrantable(a, role.permissions, `لا يمكنك إسناد الدور "${roleName}" لأن فيه صلاحيات لا تملكها`);
        if (existing && existing.id === a.userId && existing.roleId !== role.id) throw new Error('لا يمكنك تغيير دورك بنفسك');
        if (existing && existing.id === a.userId && wantActive === false) throw new Error('لا يمكنك إيقاف حسابك');
        if (existing && existing.id !== a.userId) assertGrantable(a, existing.role?.permissions ?? [], `الموظف ${existing.name} لديه صلاحيات لا تملكها، فلا يمكنك تعديل حسابه`);
        await assertEmailFree(this.prisma, email, existing?.id);
        if (existing) keepCode(existing.code, sentCode);
        if (sentCode && existing?.code !== sentCode && (await this.prisma.user.count({ where: { companyId: a.companyId, code: sentCode, ...(existing ? { id: { not: existing.id } } : {}) } }))) {
          throw new Error(`الكود ${sentCode} مستخدم لموظف آخر`);
        }
      });
      if (pin) {
        await asRow(async () => {
          assertPinStrength(pin, role.permissions);
          await assertPinFree(this.prisma, a.companyId, pin, branchIds, existing?.id);
        });
      }
      const data = {
        name, roleId: role.id, email: email ?? null, isActive: wantActive ?? existing?.isActive ?? true,
        ...(sentCode && !existing?.code ? { code: sentCode } : {}),
        ...(pin ? pinData(pin) : {}),
        // مثل شاشة الموظفين: كلمة المرور المستوردة مؤقتة يغيّرها الموظف عند أول دخول
        ...(password ? { passwordHash: hashPassword(password), mustChangePassword: true } : {}),
      };
      // حد مستخدمي لوحة التحكم في الباقة (حساب جديد للوحة، أو تفعيل حساب بكلمة مرور)
      if (password && data.isActive && !(existing?.passwordHash && existing.isActive)) {
        const c = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { maxUsers: true } });
        if (c.maxUsers != null) {
          const n = await this.prisma.user.count({ where: { companyId: a.companyId, isActive: true, passwordHash: { not: null }, ...(existing ? { id: { not: existing.id } } : {}) } });
          if (n >= c.maxUsers) throw new RowError(`باقتك تسمح بـ ${c.maxUsers} مستخدمين للوحة التحكم`);
        }
      }
      if (existing) {
        const ex = existing;
        await asRow(() => this.prisma.$transaction(async (tx) => {
          // لا يُوقَف آخر مدير ولا يُنقل إلى دور بلا «الكل»
          await guardLastAdmin(tx, a.companyId, { user: { id: ex.id, isActive: data.isActive, roleId: role.id } });
          await tx.userBranch.deleteMany({ where: { userId: ex.id } });
          await tx.user.update({
            where: { id: ex.id },
            // تغيّرت كلمة المرور أو أُوقف الحساب: تُلغى جلساته المفتوحة
            data: { ...data, ...((password || !data.isActive) && existing.id !== a.userId ? { tokenVersion: { increment: 1 } } : {}), branches: { create: branchIds.map((branchId) => ({ branchId })) } },
          });
        }));
        await refreshPinKeys(this.prisma, existing.id);
        // الدور أو الإيقاف أو الفروع الجديدة تسري فورًا على جلسته المفتوحة
        forgetUser(existing.id);
        forgetScope(existing.id);
        return 'updated';
      }
      if (!pin && !password) throw new RowError('أدخل PIN للكاشير أو كلمة مرور للوحة التحكم');
      const taken = async (c: string) => !!(await this.prisma.user.count({ where: { companyId: a.companyId, code: c } }));
      const created = await this.prisma.user.create({
        data: { ...data, code: sentCode ?? (await nextCode(this.prisma, a.companyId, 'EMP', taken)), companyId: a.companyId, branches: { create: branchIds.map((branchId) => ({ branchId })) } },
      });
      await refreshPinKeys(this.prisma, created.id);
      return 'created';
    });
  }
}

/** نوع صنف المخزون من نص الملف: عربي أو إنجليزي أو بادئة الكود */
function itemType(t: string): 'RAW' | 'PACKAGING' | 'PREPARED' | 'RESALE' | null {
  const v = t.trim().toLowerCase();
  if (!v || ['خام', 'raw', 'rm'].includes(v)) return 'RAW';
  if (['تغليف', 'تعبئة', 'packaging', 'pk'].includes(v)) return 'PACKAGING';
  if (['مُحضّر', 'محضر', 'نصف مصنع', 'prepared', 'sf'].includes(v)) return 'PREPARED';
  if (['جاهز', 'جاهز للبيع', 'resale', 'rd'].includes(v)) return 'RESALE';
  return null;
}

/** يحوّل خطأ التحقق إلى خطأ صف يظهر للمستخدم برسالته */
async function asRow(fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    throw new RowError((e as Error).message);
  }
}
