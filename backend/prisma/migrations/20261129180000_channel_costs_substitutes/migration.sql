-- تكلفة إضافية حسب القناة (استيكر المزوّد، كيس التوصيل…)
CREATE TABLE "ChannelCost" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "orderType" "OrderType" NOT NULL,
    "providerId" UUID,
    "productId" UUID,
    "itemId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "per" TEXT NOT NULL DEFAULT 'ITEM',
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChannelCost_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ChannelCost_companyId_orderType_idx" ON "ChannelCost"("companyId", "orderType");
ALTER TABLE "ChannelCost" ADD CONSTRAINT "ChannelCost_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "DeliveryProvider"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChannelCost" ADD CONSTRAINT "ChannelCost_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChannelCost" ADD CONSTRAINT "ChannelCost_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- بدائل مكوّنات الوصفة بالأولوية
CREATE TABLE "RecipeSubstitute" (
    "id" UUID NOT NULL,
    "recipeLineId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "RecipeSubstitute_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RecipeSubstitute_recipeLineId_itemId_key" ON "RecipeSubstitute"("recipeLineId", "itemId");
ALTER TABLE "RecipeSubstitute" ADD CONSTRAINT "RecipeSubstitute_recipeLineId_fkey" FOREIGN KEY ("recipeLineId") REFERENCES "RecipeLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecipeSubstitute" ADD CONSTRAINT "RecipeSubstitute_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
