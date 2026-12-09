import { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient;
/** لقطة كيان مسطّحة: حقل ← قيمة (نص، رقم، منطقي، أو قائمة نصوص) */
export type Snap = Record<string, string | number | boolean | null | string[]>;
export interface Ctx { companyId: string; params: Record<string, string>; body: any; res: any }

export interface AuditRoute {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string; // بعد البادئة api/v1، بصيغة Express مثل /admin/menu/products/:id
  action: string; // مثل product.update
  label: string; // وصف عربي للحدث
  entity?: string;
  /** معرّف الكيان: من المسار أو الاستجابة */
  id?: (c: Ctx) => string | undefined | null;
  /** لقطة قبل وبعد لاستخراج «ما الذي تغيّر» */
  load?: (db: Db, id: string, c: Ctx) => Promise<Snap | null>;
  /** حقول مختصرة تُحفظ بدل اللقطة (للاستيراد والعمليات) */
  meta?: (c: Ctx) => unknown;
}

const OMIT = new Set(['id', 'companyId', 'createdAt', 'updatedAt', 'tokenVersion', 'lastLoginAt', 'lastSeenAt', 'lastSyncAt']);
/** حقول سرية: يُسجَّل تغيّرها فقط دون القيمة */
export const SECRET = /hash|password|secret|token|apikey|privatekey|csr|certificate|providerkey|pin$|pinsealed|totp|recovery/i;

/** لقطة عامة: الحقول البسيطة للسجل دون المعرّفات والتواريخ الفنية */
function plain(row: Record<string, unknown> | null): Snap | null {
  if (!row) return null;
  const out: Snap = {};
  for (const [k, v] of Object.entries(row)) {
    if (OMIT.has(k) || v === undefined) continue;
    if (v instanceof Date) out[k] = v.toISOString();
    else if (v instanceof Prisma.Decimal) out[k] = Number(v);
    else if (Array.isArray(v)) out[k] = v.filter((x) => typeof x !== 'object').map(String);
    else if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) out[k] = v as string | number | boolean | null;
  }
  return out;
}
const generic = (model: string) => async (db: Db, id: string) =>
  plain(await (db as any)[model].findUnique({ where: { id } }));

const pid = (c: Ctx) => c.params.id;
const rid = (c: Ctx) => c.res?.id;
const either = (c: Ctx) => c.params.id ?? c.res?.id;

async function product(db: Db, id: string): Promise<Snap | null> {
  const p = await db.product.findUnique({
    where: { id },
    include: { category: { select: { name: true } }, modifierGroups: { include: { group: { select: { name: true } } } }, stockItem: { select: { name: true } }, parent: { select: { name: true } } },
  });
  if (!p) return null;
  const { category, modifierGroups, stockItem, parent, categoryId: _c, stockItemId: _s, parentId: _p, ...rest } = p;
  return {
    ...plain(rest)!, category: category.name, modifierGroups: modifierGroups.map((g) => g.group.name).sort(),
    stockItem: stockItem?.name ?? null, parent: parent?.name ?? null,
  };
}

async function modifierGroup(db: Db, id: string): Promise<Snap | null> {
  const g = await db.modifierGroup.findUnique({ where: { id }, include: { modifiers: true } });
  if (!g) return null;
  const { modifiers, ...rest } = g;
  const s = plain(rest)!;
  // كل إضافة: سعرها وحالتها (تغيير سعر إضافة يظهر كسطر مستقل)
  for (const m of modifiers) {
    s[`modifier:${m.name}`] = m.price;
    if (!m.isActive) s[`modifier:${m.name}:off`] = true;
  }
  return s;
}

async function user(db: Db, id: string): Promise<Snap | null> {
  const u = await db.user.findUnique({ where: { id }, include: { role: { select: { name: true } }, branches: { include: { branch: { select: { name: true } } } } } });
  if (!u) return null;
  const { role, branches, roleId: _r, ...rest } = u;
  return { ...plain(rest)!, role: role.name, branches: branches.map((b) => b.branch.name).sort() };
}

async function role(db: Db, id: string): Promise<Snap | null> {
  const r = await db.role.findUnique({ where: { id } });
  return r ? { name: r.name, permissions: [...r.permissions].sort() } : null;
}

async function branch(db: Db, id: string): Promise<Snap | null> {
  const b = await db.branch.findUnique({ where: { id }, include: { region: { select: { name: true } }, franchisee: { select: { name: true } } } });
  if (!b) return null;
  const { region, franchisee, regionId: _r, franchiseeId: _f, ...rest } = b;
  return { ...plain(rest)!, region: region?.name ?? null, franchisee: franchisee?.name ?? null };
}

async function branchPrice(db: Db, productId: string, c: Ctx): Promise<Snap | null> {
  const [p, b, bp] = await Promise.all([
    db.product.findUnique({ where: { id: productId }, select: { name: true, price: true } }),
    db.branch.findUnique({ where: { id: c.body?.branchId }, select: { name: true } }),
    c.body?.branchId ? db.branchPrice.findUnique({ where: { branchId_productId: { branchId: c.body.branchId, productId } } }) : null,
  ]);
  if (!p) return null;
  return { name: `${p.name} — ${b?.name ?? ''}`, branchPrice: bp?.price ?? null, isAvailable: bp?.isAvailable ?? true };
}

async function recipe(db: Db, productId: string): Promise<Snap | null> {
  const p = await db.product.findUnique({ where: { id: productId }, include: { recipe: { include: { item: { select: { name: true } } } } } });
  if (!p) return null;
  const s: Snap = { name: p.name };
  for (const l of p.recipe) s[`item:${l.item.name}`] = Number(l.quantity);
  return s;
}

async function modifierRecipe(db: Db, modifierId: string): Promise<Snap | null> {
  const m = await db.modifier.findUnique({ where: { id: modifierId }, include: { recipe: { include: { item: { select: { name: true } } } } } });
  if (!m) return null;
  const s: Snap = { name: m.name };
  for (const l of m.recipe) s[`item:${l.item.name}`] = Number(l.quantity);
  return s;
}

async function company(db: Db, id: string): Promise<Snap | null> {
  return plain(await db.company.findUnique({ where: { id } }));
}

const crud = (base: string, entity: string, label: string, load: AuditRoute['load'], opts: { del?: boolean } = {}): AuditRoute[] => [
  { method: 'POST', path: base, action: `${entity}.create`, label: `إضافة ${label}`, entity, id: rid, load },
  { method: 'PUT', path: `${base}/:id`, action: `${entity}.update`, label: `تعديل ${label}`, entity, id: pid, load },
  ...(opts.del ? [{ method: 'DELETE' as const, path: `${base}/:id`, action: `${entity}.delete`, label: `حذف ${label}`, entity, id: pid, load }] : []),
];

const importMeta = (c: Ctx) => {
  const r = c.res ?? {};
  return { rows: Array.isArray(c.body?.rows) ? c.body.rows.length : undefined, created: r.created, updated: r.updated, errors: Array.isArray(r.errors) ? r.errors.length : r.errors };
};

const IMPORT_LABEL: Record<string, string> = {
  branches: 'الفروع', categories: 'التصنيفات', modifiers: 'الإضافات', products: 'المنتجات',
  inventoryItems: 'أصناف المخزون', suppliers: 'الموردون', roles: 'الأدوار', users: 'المستخدمون',
};

export const AUDIT_ROUTES: AuditRoute[] = [
  // المنشأة والإعدادات
  { method: 'PUT', path: '/admin/company', action: 'company.update', label: 'تعديل بيانات المنشأة', entity: 'company', id: (c) => c.companyId, load: company },
  { method: 'POST', path: '/admin/company/logo', action: 'company.logo', label: 'تغيير شعار المنشأة', entity: 'company', id: (c) => c.companyId },
  { method: 'DELETE', path: '/admin/company/logo', action: 'company.logo', label: 'حذف شعار المنشأة', entity: 'company', id: (c) => c.companyId },
  ...crud('/admin/branches', 'branch', 'فرع', branch),
  {
    method: 'POST', path: '/admin/branches/:id/transfer', action: 'branch.transfer', label: 'نقل ملكية فرع', entity: 'branch', id: pid, load: branch,
    meta: (c) => ({ ownership: c.body?.ownership, franchiseeId: c.body?.franchiseeId ?? null, effectiveDate: c.body?.effectiveDate, approvalRef: c.body?.approvalRef }),
  },
  { method: 'DELETE', path: '/admin/branches/:id/transfer/:tid', action: 'branch.transfer_cancel', label: 'إلغاء نقل ملكية مجدول', entity: 'branch', id: pid, load: branch },
  { method: 'POST', path: '/admin/branches/:id/tables', action: 'table.create', label: 'إضافة طاولة', entity: 'branch', id: pid, meta: (c) => ({ name: c.body?.name }) },
  { method: 'DELETE', path: '/admin/tables/:id', action: 'table.delete', label: 'حذف طاولة', entity: 'table', id: pid },
  { method: 'POST', path: '/admin/devices', action: 'device.create', label: 'إضافة جهاز كاشير', entity: 'device', id: rid, load: generic('device') },
  { method: 'POST', path: '/admin/devices/:id/token', action: 'device.token', label: 'إصدار رمز ربط لجهاز', entity: 'device', id: pid, load: generic('device') },
  { method: 'POST', path: '/admin/devices/:id/unlink', action: 'device.unlink_request', label: 'طلب فك ارتباط جهاز', entity: 'device', id: pid, load: generic('device') },
  { method: 'DELETE', path: '/admin/devices/:id/unlink', action: 'device.unlink_cancel', label: 'إلغاء طلب فك ارتباط جهاز', entity: 'device', id: pid, load: generic('device') },
  { method: 'POST', path: '/admin/devices/:id/unlink/confirm', action: 'device.unlink', label: 'فك ارتباط جهاز (بالرمز)', entity: 'device', id: pid, load: generic('device') },
  { method: 'DELETE', path: '/admin/devices/:id', action: 'device.delete', label: 'حذف جهاز', entity: 'device', id: pid, load: generic('device') },
  ...crud('/admin/regions', 'region', 'منطقة', generic('region')),
  ...crud('/admin/franchisees', 'franchisee', 'شركة امتياز', generic('franchisee')),
  { method: 'PUT', path: '/admin/menu-qr/settings', action: 'menuqr.settings', label: 'إعدادات المنيو الإلكتروني', entity: 'company', id: (c) => c.companyId, load: company },
  { method: 'PUT', path: '/admin/menu-qr/branches/:id', action: 'menuqr.branch', label: 'المنيو الإلكتروني لفرع', entity: 'branch', id: pid, load: branch },
  ...crud('/admin/tenders', 'tender', 'طريقة دفع', generic('tender')),
  ...crud('/admin/promotions', 'promotion', 'عرض', generic('promotion'), { del: true }),
  { method: 'PUT', path: '/admin/promotions/:id/active', action: 'promotion.toggle', label: 'تفعيل/إيقاف عرض', entity: 'promotion', id: pid, load: generic('promotion') },
  { method: 'POST', path: '/admin/promotions/:id/duplicate', action: 'promotion.duplicate', label: 'نسخ عرض', entity: 'promotion', id: rid, load: generic('promotion') },
  { method: 'PUT', path: '/admin/zatca/settings', action: 'zatca.settings', label: 'إعدادات الفوترة الإلكترونية', entity: 'company', id: (c) => c.companyId, load: company },
  { method: 'POST', path: '/admin/zatca/devices/:id/onboard', action: 'zatca.onboard', label: 'ربط جهاز بهيئة الزكاة', entity: 'device', id: pid },

  // المستخدمون والصلاحيات
  ...crud('/admin/roles', 'role', 'دور وصلاحياته', role),
  ...crud('/admin/users', 'user', 'مستخدم', user),
  { method: 'PUT', path: '/auth/me', action: 'auth.profile', label: 'تعديل الملف الشخصي', entity: 'user', id: (c) => c.params.__user, load: user },
  { method: 'PUT', path: '/auth/me/password', action: 'auth.password', label: 'تغيير كلمة المرور', entity: 'user', id: (c) => c.params.__user },
  { method: 'POST', path: '/auth/logout-all', action: 'auth.logout_all', label: 'تسجيل الخروج من كل الأجهزة', entity: 'user', id: (c) => c.params.__user },

  // المنيو والأسعار
  ...crud('/admin/menu/categories', 'category', 'تصنيف', generic('category'), { del: true }),
  ...crud('/admin/menu/products', 'product', 'منتج', product, { del: true }),
  { method: 'POST', path: '/admin/menu/products/:id/image', action: 'product.image', label: 'تغيير صورة منتج', entity: 'product', id: pid },
  { method: 'DELETE', path: '/admin/menu/products/:id/image', action: 'product.image', label: 'حذف صورة منتج', entity: 'product', id: pid },
  { method: 'PUT', path: '/admin/menu/products/:id/branch-price', action: 'product.branch_price', label: 'سعر منتج في فرع', entity: 'product', id: pid, load: branchPrice },
  { method: 'POST', path: '/admin/menu/modifier-groups', action: 'modifiers.create', label: 'إضافة مجموعة إضافات', entity: 'modifierGroup', id: rid, load: modifierGroup },
  { method: 'PUT', path: '/admin/menu/modifier-groups/:id', action: 'modifiers.update', label: 'تعديل مجموعة إضافات', entity: 'modifierGroup', id: pid, load: modifierGroup },
  ...crud('/admin/channels/providers', 'provider', 'مزود توصيل', generic('deliveryProvider')),
  { method: 'PUT', path: '/admin/channels/prices/:productId', action: 'product.channel_price', label: 'أسعار منتج في القنوات', entity: 'product', id: (c) => c.params.productId, meta: (c) => c.body },
  { method: 'POST', path: '/admin/sync-checks', action: 'sync_check.create', label: 'طلب تحقق من وصول المبيعات', entity: 'syncCheck', id: rid, meta: (c) => ({ untilDate: c.body?.untilDate }) },
  { method: 'POST', path: '/admin/sync-checks/:id/close', action: 'sync_check.close', label: 'إنهاء طلب تحقق من وصول المبيعات', entity: 'syncCheck', id: pid, meta: (c) => ({ reason: c.body?.reason }) },
  { method: 'POST', path: '/admin/sync-checks/:id/recheck', action: 'sync_check.recheck', label: 'إعادة فحص وصول المبيعات', entity: 'syncCheck', id: pid },
  { method: 'POST', path: '/admin/channels/costs', action: 'channel.cost_add', label: 'إضافة تكلفة حسب القناة', entity: 'channelCost', id: rid, meta: (c) => c.body },
  { method: 'DELETE', path: '/admin/channels/costs/:id', action: 'channel.cost_delete', label: 'حذف تكلفة حسب القناة', entity: 'channelCost', id: pid },

  // المخزون والوصفات
  ...crud('/admin/inventory/categories', 'invCategory', 'تصنيف مخزون', generic('inventoryCategory'), { del: true }),
  ...crud('/admin/inventory/items', 'item', 'صنف مخزون', generic('inventoryItem')),
  { method: 'PUT', path: '/admin/inventory/recipes/:productId', action: 'recipe.update', label: 'تعديل وصفة منتج', entity: 'product', id: (c) => c.params.productId, load: recipe },
  { method: 'PUT', path: '/admin/inventory/modifier-recipes/:modifierId', action: 'recipe.modifier', label: 'تعديل وصفة إضافة', entity: 'modifier', id: (c) => c.params.modifierId, load: modifierRecipe },
  { method: 'PUT', path: '/admin/inventory/items/:id/production-recipe', action: 'recipe.production', label: 'تعديل وصفة تحضير صنف', entity: 'item', id: pid, meta: (c) => c.body },
  ...crud('/admin/inventory/suppliers', 'supplier', 'مورد', generic('supplier')),
  { method: 'POST', path: '/admin/inventory/supplier-payments', action: 'supplier.payment', label: 'دفعة لمورد', entity: 'supplier', id: (c) => c.body?.supplierId, meta: (c) => ({ amount: c.body?.amount, method: c.body?.method, reference: c.body?.reference }) },
  { method: 'POST', path: '/admin/inventory/purchase-invoices', action: 'purchase.create', label: 'إنشاء فاتورة شراء', entity: 'purchase', id: rid },
  { method: 'PUT', path: '/admin/inventory/purchase-invoices/:id', action: 'purchase.update', label: 'تعديل فاتورة شراء', entity: 'purchase', id: pid },
  { method: 'DELETE', path: '/admin/inventory/purchase-invoices/:id', action: 'purchase.delete', label: 'حذف فاتورة شراء', entity: 'purchase', id: pid },
  { method: 'POST', path: '/admin/inventory/purchase-invoices/:id/post', action: 'purchase.post', label: 'ترحيل فاتورة شراء', entity: 'purchase', id: pid },
  { method: 'POST', path: '/admin/inventory/purchase-invoices/:id/returns', action: 'purchase.return', label: 'مرتجع مشتريات', entity: 'purchase', id: pid },
  { method: 'POST', path: '/admin/inventory/purchase-returns/:id/post', action: 'purchase.return_post', label: 'ترحيل مرتجع مشتريات', entity: 'purchaseReturn', id: pid },
  { method: 'DELETE', path: '/admin/inventory/purchase-returns/:id', action: 'purchase.return_delete', label: 'حذف مرتجع مشتريات', entity: 'purchaseReturn', id: pid },
  {
    method: 'POST', path: '/admin/supply/purchase-orders/:id/lines/:lineId/price', action: 'po.receive_price_decision', label: 'اعتماد أو رفض سعر استلام',
    entity: 'purchaseOrder', id: pid, meta: (c) => ({ lineId: c.params?.lineId, approve: c.body?.approve, note: c.body?.note }),
  },
  {
    method: 'PUT', path: '/admin/supply/flow', action: 'supply.flow_update', label: 'تعديل إعدادات التوريد وسعر الاستلام', entity: 'company',
    meta: (c) => ({ receivePrice: c.body?.receivePrice, pettyPurchase: c.body?.pettyPurchase, franchiseShort: c.body?.franchiseShort }),
  },
  {
    method: 'POST', path: '/admin/supply/petty/:id/decide', action: 'petty.decide', label: 'اعتماد أو رفض مشتريات نقدية من فرع',
    entity: 'pettyPurchase', id: pid, meta: (c) => ({ approve: c.body?.approve, note: c.body?.note }),
  },
  { method: 'POST', path: '/admin/supply/petty/:id/receipt', action: 'petty.receipt', label: 'إرفاق إيصال مشتريات نقدية', entity: 'pettyPurchase', id: pid },
  {
    method: 'POST', path: '/admin/supply/requests/:id/credit-notes', action: 'supply.credit_note', label: 'إشعار دائن على فاتورة توريد امتياز',
    entity: 'supplyRequest', id: pid, meta: (c) => ({ number: c.res?.number, status: c.res?.status, net: c.res?.netAmount, reason: c.body?.reason }),
  },
  {
    method: 'POST', path: '/admin/supply/credit-notes/:id/decide', action: 'supply.credit_note_decision', label: 'اعتماد أو رفض إشعار دائن توريد',
    entity: 'supplyCreditNote', id: pid, meta: (c) => ({ approve: c.body?.approve, note: c.body?.note }),
  },
  { method: 'POST', path: '/admin/inventory/documents', action: 'stockdoc.create', label: 'إنشاء مستند مخزون', entity: 'stockDocument', id: rid, meta: (c) => ({ type: c.body?.type }) },
  { method: 'POST', path: '/admin/inventory/documents/:id/post', action: 'stockdoc.post', label: 'ترحيل مستند مخزون (جرد/تحويل/هالك)', entity: 'stockDocument', id: pid },
  { method: 'DELETE', path: '/admin/inventory/documents/:id', action: 'stockdoc.delete', label: 'حذف مستند مخزون', entity: 'stockDocument', id: pid },
  { method: 'POST', path: '/admin/inventory/production/orders', action: 'production.create', label: 'أمر تحضير', entity: 'production', id: rid },
  { method: 'POST', path: '/admin/inventory/production/orders/:id/complete', action: 'production.complete', label: 'إتمام أمر تحضير', entity: 'production', id: pid },
  { method: 'DELETE', path: '/admin/inventory/production/orders/:id', action: 'production.delete', label: 'حذف أمر تحضير', entity: 'production', id: pid },

  // مستحقات الامتياز
  { method: 'POST', path: '/admin/franchise-fees/issue', action: 'franchise.statement_issue', label: 'إصدار كشف مستحقات امتياز', entity: 'franchisee', id: (c) => c.body?.franchiseeId, meta: (c) => ({ number: c.res?.number, period: c.res?.period, total: c.res?.total }) },
  { method: 'PUT', path: '/admin/franchise-fees/:id/sap', action: 'franchise.statement_sap', label: 'رقم فاتورة SAP لكشف امتياز', entity: 'franchiseStatement', id: pid, meta: (c) => ({ number: c.res?.number, sapInvoiceNo: c.body?.sapInvoiceNo }) },
  { method: 'DELETE', path: '/admin/franchise-fees/:id', action: 'franchise.statement_void', label: 'إلغاء كشف مستحقات امتياز', entity: 'franchiseStatement', id: pid, meta: (c) => ({ number: c.res?.number, reason: c.body?.reason }) },

  // الإقفالات
  {
    method: 'POST', path: '/admin/business-days/shifts/:shiftId/recount', action: 'shift.recount', label: 'تصحيح النقد المعدود لوردية مغلقة',
    entity: 'shift', id: (c) => c.params?.shiftId, meta: (c) => ({ counted: c.body?.counted, reason: c.body?.reason, previous: c.res?.previous }),
  },
  { method: 'POST', path: '/admin/business-days/:id/close', action: 'day.close', label: 'إقفال يوم عمل يدويًا', entity: 'businessDay', id: pid },
  { method: 'POST', path: '/admin/sync-rejections/:id/retry', action: 'sync.retry', label: 'إعادة معالجة طلب رفضه الخادم', entity: 'syncRejection', id: pid },
  { method: 'POST', path: '/admin/insights/flags/:id/review', action: 'orderFlag.review', label: 'مراجعة تنبيه على طلب', entity: 'orderFlag', id: pid, meta: (c) => ({ note: c.body?.note ?? null }) },
  { method: 'POST', path: '/admin/sync-rejections/:id/dismiss', action: 'sync.dismiss', label: 'تجاهل طلب رفضه الخادم', entity: 'syncRejection', id: pid },
  { method: 'POST', path: '/admin/periods/close', action: 'period.close', label: 'إقفال فترة محاسبية', entity: 'period', id: rid, meta: (c) => ({ from: c.body?.from, to: c.body?.to, branchId: c.body?.branchId }) },
  { method: 'POST', path: '/admin/periods/close-batch', action: 'period.close_batch', label: 'إقفال شهر لعدة فروع', entity: 'period', meta: (c) => ({ month: c.body?.month, requested: c.body?.branchIds?.length, closed: c.res?.closed, skipped: c.res?.skipped?.length }) },
  { method: 'DELETE', path: '/admin/periods/:id', action: 'period.reopen', label: 'إعادة فتح فترة مقفلة', entity: 'period', id: pid },

  // الاستيراد
  ...['branches', 'categories', 'modifiers', 'products', 'inventoryItems', 'suppliers', 'roles', 'users'].map((t) => ({
    method: 'POST' as const, path: `/admin/import/${t}`, action: `import.${t}`, label: `استيراد من Excel: ${IMPORT_LABEL[t]}`, entity: 'import', meta: importMeta,
  })),
];

/** تطابق المسار مع نمط Express (/:param) */
export function matchRoute(method: string, path: string) {
  for (const r of AUDIT_ROUTES) {
    if (r.method !== method) continue;
    const a = r.path.split('/'), b = path.split('/');
    if (a.length !== b.length) continue;
    const params: Record<string, string> = {};
    if (a.every((seg, i) => (seg.startsWith(':') ? ((params[seg.slice(1)] = b[i]), true) : seg === b[i]))) return { route: r, params };
  }
  return null;
}

export interface Change { f: string; from: unknown; to: unknown }

/** الفروق بين لقطتين: الحقول السرية تُذكر دون قيمها، والقوائم تُذكر بالمضاف والمحذوف */
export function diff(before: Snap | null, after: Snap | null): Change[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const out: Change[] = [];
  for (const f of keys) {
    const a = before?.[f] ?? null, b = after?.[f] ?? null;
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if (SECRET.test(f)) {
      out.push({ f, from: a == null ? null : '•••', to: b == null ? null : '•••' });
    } else if (Array.isArray(a) || Array.isArray(b)) {
      const x = (a as string[] | null) ?? [], y = (b as string[] | null) ?? [];
      out.push({ f, from: x.filter((v) => !y.includes(v)), to: y.filter((v) => !x.includes(v)) });
    } else {
      out.push({ f, from: a, to: b });
    }
  }
  return out;
}
