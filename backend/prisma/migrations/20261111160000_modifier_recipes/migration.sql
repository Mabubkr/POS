-- CreateTable
CREATE TABLE "ModifierRecipeLine" (
    "id" UUID NOT NULL,
    "modifierId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "replacesItemId" UUID,

    CONSTRAINT "ModifierRecipeLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ModifierRecipeLine_modifierId_itemId_key" ON "ModifierRecipeLine"("modifierId", "itemId");

-- AddForeignKey
ALTER TABLE "ModifierRecipeLine" ADD CONSTRAINT "ModifierRecipeLine_modifierId_fkey" FOREIGN KEY ("modifierId") REFERENCES "Modifier"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModifierRecipeLine" ADD CONSTRAINT "ModifierRecipeLine_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModifierRecipeLine" ADD CONSTRAINT "ModifierRecipeLine_replacesItemId_fkey" FOREIGN KEY ("replacesItemId") REFERENCES "InventoryItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
