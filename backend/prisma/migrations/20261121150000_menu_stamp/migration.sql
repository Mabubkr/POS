-- ح-04: علامة تغيّر المنيو، تصل الأجهزة مع كل دفع فتسحب المنيو خلال ثوانٍ بدل 5 دقائق
ALTER TABLE "Company" ADD COLUMN "menuChangedAt" TIMESTAMP(3);
