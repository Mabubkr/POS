-- نسبة الهدر في سطر الوصفة: الكمية المخصومة والمكلَّفة = الكمية × (1 + النسبة/100)
ALTER TABLE "RecipeLine" ADD COLUMN "lossPct" DECIMAL(7,3) NOT NULL DEFAULT 0;
