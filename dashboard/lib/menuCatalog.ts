/** مسببات الحساسية وشارات المنيو الإلكتروني (المفاتيح نفسها في الخادم) */
export const ALLERGENS: Record<string, { ar: string; en: string; icon: string }> = {
  MILK: { ar: 'حليب', en: 'Milk', icon: '🥛' },
  EGG: { ar: 'بيض', en: 'Egg', icon: '🥚' },
  NUTS: { ar: 'مكسرات', en: 'Tree nuts', icon: '🌰' },
  PEANUT: { ar: 'فول سوداني', en: 'Peanut', icon: '🥜' },
  GLUTEN: { ar: 'جلوتين (قمح)', en: 'Gluten', icon: '🌾' },
  SOY: { ar: 'صويا', en: 'Soy', icon: '🫘' },
  FISH: { ar: 'سمك', en: 'Fish', icon: '🐟' },
  SHELLFISH: { ar: 'قشريات', en: 'Shellfish', icon: '🦐' },
  SESAME: { ar: 'سمسم', en: 'Sesame', icon: '⚪' },
  MUSTARD: { ar: 'خردل', en: 'Mustard', icon: '🟡' },
  CELERY: { ar: 'كرفس', en: 'Celery', icon: '🥬' },
  SULPHITES: { ar: 'كبريتات', en: 'Sulphites', icon: '🧪' },
  LUPIN: { ar: 'ترمس', en: 'Lupin', icon: '🌼' },
  MOLLUSCS: { ar: 'رخويات', en: 'Molluscs', icon: '🐚' },
};

export const TAGS: Record<string, { ar: string; en: string; tone: string }> = {
  NEW: { ar: 'جديد', en: 'New', tone: 'brand' },
  POPULAR: { ar: 'الأكثر طلبًا', en: 'Popular', tone: 'gold' },
  SIGNATURE: { ar: 'مميز', en: 'Signature', tone: 'dark' },
  SEASONAL: { ar: 'موسمي', en: 'Seasonal', tone: 'rose' },
  VEGAN: { ar: 'نباتي', en: 'Vegan', tone: 'green' },
  HEALTHY: { ar: 'صحي', en: 'Healthy', tone: 'green' },
  SPICY: { ar: 'حار', en: 'Spicy', tone: 'red' },
};

export const DEFAULT_MENU_COLOR = '#0F6B4C';
