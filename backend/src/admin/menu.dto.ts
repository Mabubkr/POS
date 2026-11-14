import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class CategoryDto {
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() nameEn?: string;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @Matches(/^#[0-9a-fA-F]{6}$/) color?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  /** كود الفئة CAT-0001: يُولَّد تلقائيًا، ويمكن إدخاله يدويًا عند التأسيس، ثم لا يتغير */
  @IsOptional() @IsString() code?: string;
}

export class ProductDto {
  @IsUUID() categoryId: string;
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() nameEn?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() sku?: string;
  @IsInt() @Min(0) price: number; // بالهللة، شامل الضريبة
  @IsOptional() @IsInt() @Min(0) @Max(10000) taxRateBp?: number;
  @IsOptional() @IsString() kitchenStation?: string;
  /** السعرات الحرارية للحصة (تظهر في المنيو الإلكتروني) */
  @IsOptional() @IsInt() @Min(0) @Max(10000) calories?: number | null;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsArray() @IsUUID('all', { each: true }) modifierGroupIds?: string[];
  // نوع الصنف: FG مُحضّر بوصفة، RD جاهز يُخصم نفسه (stockItemId)
  @IsOptional() @IsIn(['FG', 'RD']) kind?: string;
  @IsOptional() @IsString() @MaxLength(24) shortName?: string;
  @IsOptional() @IsString() sapCode?: string;
  @IsOptional() @IsUUID() stockItemId?: string | null;
  // مقاس تحت منتج أب
  @IsOptional() @IsUUID() parentId?: string | null;
  @IsOptional() @IsString() @MaxLength(20) sizeName?: string;
  @IsOptional() @Matches(/^[A-Za-z0-9]{1,4}$/, { message: 'رمز المقاس حروف أو أرقام إنجليزية (مثل S أو M)' }) sizeCode?: string;
}

export class ModifierDto {
  @IsOptional() @IsUUID() id?: string; // موجود = تعديل، غير موجود = إضافة
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() nameEn?: string;
  @IsInt() @Min(0) price: number;
  @IsOptional() @IsString() sku?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class ModifierGroupDto {
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() nameEn?: string;
  @IsInt() @Min(0) minSelect: number;
  @IsInt() @Min(1) maxSelect: number;
  @IsArray() @ValidateNested({ each: true }) @Type(() => ModifierDto)
  modifiers: ModifierDto[];
}

export class BranchPriceDto {
  @IsUUID() branchId: string;
  @IsOptional() @IsInt() @Min(0) price?: number | null; // null = إزالة السعر الخاص
  @IsOptional() @IsBoolean() isAvailable?: boolean;
}
