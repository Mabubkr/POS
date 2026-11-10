import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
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
}

export class ModifierDto {
  @IsOptional() @IsUUID() id?: string; // موجود = تعديل، غير موجود = إضافة
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() nameEn?: string;
  @IsInt() @Min(0) price: number;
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
