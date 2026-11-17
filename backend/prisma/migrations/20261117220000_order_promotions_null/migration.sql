-- الطلبات بلا عروض: قيمة فارغة بدل JSON null (كانت تعطّل إحصاءات العروض)
UPDATE "Order" SET "promotions" = NULL WHERE "promotions" = 'null'::jsonb;
