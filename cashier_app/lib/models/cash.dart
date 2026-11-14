/// أسباب حركات النقد في الدرج (نفس أكواد الخادم)
const cashOutReasons = {
  'BANK_DEPOSIT': 'إيداع بنكي',
  'PETTY_EXPENSE': 'مصروف نثري',
  'SUPPLIER_PAYMENT': 'دفع لمورد',
  'OTHER_OUT': 'إخراج آخر',
};
const cashInReasons = {'FLOAT_IN': 'إضافة فكة / عهدة', 'OTHER_IN': 'إدخال آخر'};
const cashReasons = {...cashOutReasons, ...cashInReasons};

