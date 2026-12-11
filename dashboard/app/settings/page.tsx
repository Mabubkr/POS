'use client';

import { useEffect, useState } from 'react';
import Shell, { ErrorBox } from '../../components/Shell';
import NotifySettings from '../../components/NotifySettings';
import { api, del, imageSrc, put } from '../../lib/api';
import { qrPng, qrSvg } from '../../lib/qr';

interface Company { name: string; nameEn: string | null; vatNumber: string | null; crNumber: string | null; logoUrl: string | null; dayCutoffMinutes: number; orderTypes?: string[]; invoiceNumberFormat?: string; blindCashCount?: boolean; keepOrderType?: boolean; driveThruPlateRequired?: boolean; loyaltyEnabled?: boolean; loyaltyEarnPerSar?: number; loyaltyJoinCode?: string | null; twoFactorPolicy?: TfaPolicy }
type TfaPolicy = 'OFF' | 'ADMINS' | 'ALL';

const ORDER_TYPES: [string, string][] = [['DRIVE_THRU', 'درايف ثرو'], ['TAKEAWAY', 'سفري'], ['DINE_IN', 'محلي'], ['DELIVERY', 'توصيل']];

const INVOICE_FORMATS: [string, string][] = [
  ['{BRANCH}-{DEVICE}-{SEQ}', 'الفرع - الجهاز - التسلسل'],
  ['{REGION}-{BRANCH}-{DEVICE}-{SEQ}', 'المنطقة - الفرع - الجهاز - التسلسل'],
  ['{BRANCH}{DEVICE}{SEQ}', 'رقم متصل بلا شرطات'],
];
const invoicePreview = (f: string) =>
  f.replace('{REGION}', 'R-QSM').replace('{BRANCH}', 'BR-0014').replace('{DEVICE}', '2').replace('{SEQ}', '0000153').replace(/^-+|-+$/g, '').replace(/--+/g, '-');

export default function SettingsPage() {
  const [form, setForm] = useState({ name: '', nameEn: '', vatNumber: '', crNumber: '', dayCutoff: 240, orderTypes: ['TAKEAWAY', 'DINE_IN', 'DELIVERY'] as string[], invoiceFormat: '{BRANCH}-{DEVICE}-{SEQ}', blindCount: false, keepType: false, plateRequired: false, loyalty: false, perSar: 1, tfa: 'OFF' as TfaPolicy });
  const [logo, setLogo] = useState<string | null>(null);
  // رمز رابط التسجيل ومدى تفعيل الولاء المحفوظ فعلًا (الرابط العام لا يعمل قبل الحفظ)
  const [join, setJoin] = useState<{ code: string | null; on: boolean }>({ code: null, on: false });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Company>('/admin/company')
      .then((c) => {
        setForm({ name: c.name, nameEn: c.nameEn ?? '', vatNumber: c.vatNumber ?? '', crNumber: c.crNumber ?? '', dayCutoff: c.dayCutoffMinutes ?? 240, orderTypes: c.orderTypes?.length ? c.orderTypes : ['TAKEAWAY', 'DINE_IN', 'DELIVERY'], invoiceFormat: c.invoiceNumberFormat ?? '{BRANCH}-{DEVICE}-{SEQ}', blindCount: c.blindCashCount ?? false, keepType: c.keepOrderType ?? false, plateRequired: c.driveThruPlateRequired ?? false, loyalty: c.loyaltyEnabled ?? false, perSar: c.loyaltyEarnPerSar ?? 1, tfa: c.twoFactorPolicy ?? 'OFF' });
        setLogo(c.logoUrl);
        setJoin({ code: c.loyaltyJoinCode ?? null, on: c.loyaltyEnabled ?? false });
      })
      .catch((e) => setError(e.message));
  }, []);

  async function save() {
    setError(null);
    setSaved(false);
    try {
      await put('/admin/company', {
        name: form.name.trim(),
        nameEn: form.nameEn.trim() || undefined,
        vatNumber: form.vatNumber.trim() || undefined,
        crNumber: form.crNumber.trim() || undefined,
        dayCutoffMinutes: form.dayCutoff,
        orderTypes: form.orderTypes,
        invoiceNumberFormat: form.invoiceFormat,
        blindCashCount: form.blindCount,
        keepOrderType: form.keepType,
        driveThruPlateRequired: form.plateRequired,
        loyaltyEnabled: form.loyalty,
        loyaltyEarnPerSar: Math.max(1, Math.floor(form.perSar) || 1),
        twoFactorPolicy: form.tfa,
      });
      setSaved(true);
      setJoin((j) => ({ ...j, on: form.loyalty }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  /** بعد تغيير الشعار نعيد تحميل الصفحة ليتحدّث شعار القائمة وأيقونة التبويب */
  async function uploadLogo(file?: File) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      await api('/admin/company/logo', { method: 'POST', body: fd });
      window.location.reload();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  async function removeLogo() {
    if (!confirm('حذف شعار المنشأة؟')) return;
    try {
      await del('/admin/company/logo');
      window.location.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Shell title="بيانات المنشأة">
      <div className="card narrow-card">
        <h2>الشعار</h2>
        <div className="logo-field">
          <div className="logo-box">
            {logo ? <img src={imageSrc(logo)!} alt="شعار المنشأة" /> : <span className="muted small">بدون شعار</span>}
          </div>
          <div className="fields">
            <label className="btn">
              {busy ? 'جارٍ الرفع…' : logo ? 'تغيير الشعار' : 'رفع شعار'}
              <input type="file" hidden accept="image/png,image/jpeg" disabled={busy}
                onChange={(e) => uploadLogo(e.target.files?.[0])} />
            </label>
            {logo && <button className="btn ghost small" onClick={removeLogo}>حذف الشعار</button>}
            <span className="muted small">
              PNG بخلفية شفافة ومربع (512×512 مثالي)، حتى 1 ميجابايت. يظهر في أيقونة المتصفح، والقائمة،
              وشاشة الكاشير، ورأس الفاتورة المطبوعة.
            </span>
          </div>
        </div>
      </div>

      <div className="card narrow-card mt">
        <h2>البيانات النظامية</h2>
        <p className="muted small">تظهر في رأس الفاتورة وفي رمز QR وملفات الفوترة الإلكترونية.</p>
        <div className="fields">
          <label>اسم المنشأة (كما في السجل) *<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>الاسم بالإنجليزية<input dir="ltr" value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
          <label>الرقم الضريبي (15 رقمًا)<input dir="ltr" inputMode="numeric" maxLength={15} value={form.vatNumber}
            onChange={(e) => setForm({ ...form, vatNumber: e.target.value.replace(/\D/g, '') })} /></label>
          <label>رقم السجل التجاري<input dir="ltr" value={form.crNumber} onChange={(e) => setForm({ ...form, crNumber: e.target.value })} /></label>
          <label>بداية يوم العمل
            <select value={form.dayCutoff} onChange={(e) => setForm({ ...form, dayCutoff: Number(e.target.value) })}>
              {[0, 60, 120, 180, 240, 300, 360].map((m) => (
                <option key={m} value={m}>{m === 0 ? '12:00 منتصف الليل (اليوم التقويمي)' : `${m / 60}:00 صباحًا`}</option>
              ))}
            </select>
            <span className="muted small">إن أُغلقت آخر وردية مع «إقفال يوم العمل» يُقفل اليوم فورًا ولو بعد منتصف الليل، وما يُفتح بعدها يتبع اليوم التالي. بدونه: مبيعات ما بعد منتصف الليل وقبل هذا الوقت تُحسب لليوم السابق في التقارير وإقفال اليوم. وردية الليل كلها تتبع يوم فتحها. التغيير يسري على الطلبات الجديدة. ويمكن تحديد وقت مختلف لفرع بعينه من شاشة الفروع (للفروع التي تعمل 24 ساعة أو تُغلق متأخرًا).</span>
          </label>
          <div>
            <strong className="small">أنواع الطلب في الكاشير</strong>
            <p className="muted small" style={{ margin: '2px 0 6px' }}>المفعّلة تظهر في الكاشير بهذا الترتيب، والأول هو النوع الافتراضي لكل طلب جديد.</p>
            <div className="chips">
              {ORDER_TYPES.map(([k, label]) => {
                const i = form.orderTypes.indexOf(k);
                const on = i >= 0;
                return (
                  <span key={k} className={`chip ${on ? 'on' : ''}`}>
                    <label className="inline check" style={{ margin: 0 }}>
                      <input type="checkbox" checked={on} disabled={on && form.orderTypes.length === 1}
                        onChange={() => setForm({ ...form, orderTypes: on ? form.orderTypes.filter((x) => x !== k) : [...form.orderTypes, k] })} />
                      {label}{i === 0 ? ' (افتراضي)' : ''}
                    </label>
                    {on && i > 0 && (
                      <button className="chip-x" title="اجعله الافتراضي" aria-label={`اجعل ${label} الافتراضي`}
                        onClick={() => setForm({ ...form, orderTypes: [k, ...form.orderTypes.filter((x) => x !== k)] })}>★</button>
                    )}
                  </span>
                );
              })}
            </div>
            <label style={{ marginTop: 8 }}>بعد كل طلب
              <select value={form.keepType ? 'keep' : 'reset'} onChange={(e) => setForm({ ...form, keepType: e.target.value === 'keep' })}>
                <option value="reset">يرجع الكاشير للنوع الافتراضي</option>
                <option value="keep">يبقى على آخر نوع اختاره الكاشير</option>
              </select>
            </label>
            {form.orderTypes.includes('DRIVE_THRU') && (
              <label className="inline check" style={{ marginTop: 6 }}>
                <input type="checkbox" checked={form.plateRequired} onChange={(e) => setForm({ ...form, plateRequired: e.target.checked })} />
                الدرايف ثرو: رقم السيارة إلزامي قبل الدفع
              </label>
            )}
          </div>
          <div>
            <strong className="small">برنامج الولاء</strong>
            <label className="inline check" style={{ marginTop: 4 }}>
              <input type="checkbox" checked={form.loyalty} onChange={(e) => setForm({ ...form, loyalty: e.target.checked })} />
              تفعيل نقاط الولاء: يطلب الكاشير جوال العميل (اختياريًا) ويسجّل نقاط الطلب على حسابه
            </label>
            {form.loyalty && (
              <label style={{ marginTop: 6, maxWidth: 320 }}>
                نقاط لكل ريال يدفعه العميل
                <input type="number" min={1} max={100} value={form.perSar} onChange={(e) => setForm({ ...form, perSar: Number(e.target.value) })} />
              </label>
            )}
            {form.loyalty && join.on && join.code && <JoinQr code={join.code} />}
            {form.loyalty && !join.on && <p className="muted small" style={{ margin: '6px 0 0' }}>احفظ الإعدادات ليظهر رابط وQR تسجيل العملاء.</p>}
            <p className="muted small" style={{ margin: '2px 0 0' }}>
              تُحسب النقاط من إجمالي الطلب بالريال الكامل، وتصلح في كل فروع المنشأة. إلغاء الطلب أو استرجاعه يعكس نقاطه.
              يصل التفعيل للأجهزة خلال دقائق. العملاء وأرصدتهم من «العملاء والولاء».
            </p>
          </div>
          <div>
            <strong className="small">إغلاق الوردية في الكاشير</strong>
            <label className="inline check" style={{ marginTop: 4 }}>
              <input type="checkbox" checked={form.blindCount} onChange={(e) => setForm({ ...form, blindCount: e.target.checked })} />
              العدّ الأعمى: لا يرى الكاشير النقد المتوقع حتى يُدخل ما عدّه
            </label>
            <p className="muted small" style={{ margin: '2px 0 0' }}>
              يعدّ الكاشير النقد دون أن يعرف الرقم المطلوب، ثم يظهر له الفرق ويمكنه إعادة العدّ قبل الإغلاق. أقوى رقابة على الصندوق.
              يصل للأجهزة خلال دقائق. تصحيح المبلغ بعد الإغلاق من «نهاية اليوم» لمن يملك صلاحية «تصحيح النقد المعدود».
            </p>
          </div>
          <div>
            <label>التحقق الثنائي لدخول لوحة التحكم
              <select value={form.tfa} onChange={(e) => setForm({ ...form, tfa: e.target.value as TfaPolicy })}>
                <option value="OFF">اختياري — يفعّله كل مستخدم من «حسابي»</option>
                <option value="ADMINS">إلزامي للمديرين (كل الصلاحيات أو إدارة الموظفين والإعدادات)</option>
                <option value="ALL">إلزامي لكل مستخدمي اللوحة</option>
              </select>
            </label>
            <p className="muted small" style={{ margin: '2px 0 0' }}>
              رمز من تطبيق على الجوال بعد كلمة المرور. من لم يفعّله بعد يُطلب منه إعداده عند دخوله التالي قبل أي شاشة. لا يؤثر على رمز PIN في الكاشير.
            </p>
          </div>
          <div>
            <strong className="small">صيغة رقم الفاتورة</strong>
            <p className="muted small" style={{ margin: '2px 0 6px' }}>
              يُطبع على الإيصال ويُبلَّغ للهيئة. كل جهاز له تسلسل لا يتكرر ولا يُصفَّر، ومع كود الفرع ورقم الجهاز لا يتكرر الرقم في المنشأة كلها.
              يمكن البدء بكود المنطقة. التغيير يسري على الفواتير الجديدة فقط.
            </p>
            <div className="chips" style={{ marginBottom: 6 }}>
              {INVOICE_FORMATS.map(([f, label]) => (
                <button key={f} type="button" className={`chip ${form.invoiceFormat === f ? 'on' : ''}`} onClick={() => setForm({ ...form, invoiceFormat: f })}>{label}</button>
              ))}
            </div>
            <input dir="ltr" className="mono" value={form.invoiceFormat} maxLength={40}
              onChange={(e) => setForm({ ...form, invoiceFormat: e.target.value.toUpperCase() })} aria-label="صيغة رقم الفاتورة" />
            <span className="muted small">
              الرموز: {'{REGION}'} كود المنطقة، {'{BRANCH}'} كود الفرع، {'{DEVICE}'} رقم الجهاز في الفرع، {'{SEQ}'} التسلسل (7 أرقام).
              مثال: <span dir="ltr" className="mono">{invoicePreview(form.invoiceFormat)}</span>
            </span>
          </div>
        </div>
        <ErrorBox error={error} />
        {saved && <div className="ok-box">تم الحفظ — تصل للكاشير خلال 5 دقائق أو عند إعادة تشغيله</div>}
        <button className="btn primary" onClick={save}>حفظ</button>
      </div>

      <NotifySettings />
    </Shell>
  );
}

/** رابط تسجيل العملاء الذاتي (يُطبع كـQR على الطاولة أو الإيصال): العميل يمسحه فيفتح نموذج جوال بلا تطبيق */
function JoinQr({ code }: { code: string }) {
  const link = `${window.location.origin}/j?c=${code}`;
  const [copied, setCopied] = useState(false);
  const download = async () => {
    const blob = await qrPng(link, 1200);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'QR تسجيل العملاء.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <div style={{ display: 'flex', gap: 14, alignItems: 'center', margin: '8px 0', flexWrap: 'wrap' }}>
      <div aria-label="رمز QR لتسجيل العملاء" style={{ width: 120, height: 120 }} dangerouslySetInnerHTML={{ __html: qrSvg(link, { size: 120 }) }} />
      <div style={{ minWidth: 220 }}>
        <strong className="small">رابط تسجيل العملاء (QR)</strong>
        <p className="muted small" style={{ margin: '2px 0 6px', wordBreak: 'break-all' }} dir="ltr">{link}</p>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn" onClick={download}>تنزيل QR</button>
          <button type="button" className="btn" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* المتصفح منع النسخ */ } }}>
            {copied ? 'تم النسخ' : 'نسخ الرابط'}
          </button>
        </div>
      </div>
    </div>
  );
}
