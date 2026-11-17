-- بداية يوم العمل لكل فرع (فارغ = إعداد المنشأة)
ALTER TABLE "Branch" ADD COLUMN "dayCutoffMinutes" INTEGER;
