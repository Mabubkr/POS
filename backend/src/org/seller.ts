/**
 * البائع الظاهر على الفاتورة: فرع الامتياز يبيع باسم شركة الامتياز ورقمها الضريبي وسجلها،
 * والفرع المملوك باسم المنشأة. العنوان دائمًا عنوان الفرع.
 */
export interface SellerIdentity {
  name: string;
  nameEn: string | null;
  vatNumber: string | null;
  crNumber: string | null;
  /** فارغ = المنشأة نفسها */
  franchiseeId: string | null;
}

type CompanyLike = { name: string; nameEn?: string | null; vatNumber: string | null; crNumber: string | null };
type FranchiseeLike = { id: string; name: string; nameEn?: string | null; vatNumber: string | null; crNumber: string | null };

export function sellerOf(branch: { ownership?: string; company: CompanyLike; franchisee?: FranchiseeLike | null }): SellerIdentity {
  const f = branch.ownership === 'FRANCHISE' ? branch.franchisee : null;
  if (f) return { name: f.name, nameEn: f.nameEn ?? null, vatNumber: f.vatNumber, crNumber: f.crNumber, franchiseeId: f.id };
  const c = branch.company;
  return { name: c.name, nameEn: c.nameEn ?? null, vatNumber: c.vatNumber, crNumber: c.crNumber, franchiseeId: null };
}
