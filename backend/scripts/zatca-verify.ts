/**
 * يتحقق الخادم مما أنتجه الكاشير في اختبار zatca_golden_test.dart:
 * تواقيع الفواتير، وطلب الشهادة (CSR) المبني على الجهاز. التشغيل: npx ts-node scripts/zatca-verify.ts
 */
import { createPublicKey, verify } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { ublFromDevice } from '../src/zatca/device-documents';
import { assembleSigned } from '../src/zatca/signer';
import { buildCanonicalXml, hashXml } from '../src/zatca/ubl';
import { join } from 'path';

const dir = join(__dirname, '..', '..', 'cashier_app', 'test', 'fixtures');
const fx = JSON.parse(readFileSync(join(dir, 'zatca_golden.json'), 'utf8'));
const out: { signatures: Record<string, string>; csrForApi: string; devicePublicKeySpkiB64: string; deviceCsrForApi: string } =
  JSON.parse(readFileSync(join(dir, 'dart_signatures.json'), 'utf8'));
const key = createPublicKey({ key: Buffer.from(fx.publicKeySpkiB64, 'base64'), format: 'der', type: 'spki' });
let ok = 0;
let total = 0;
const check = (label: string, valid: boolean) => {
  total++;
  if (valid) ok++;
  console.log(valid ? 'ok  ' : 'FAIL', label);
};

for (const [hash, sig] of Object.entries(out.signatures)) {
  check(`توقيع ${hash.slice(0, 16)}`, verify('sha256', Buffer.from(hash, 'base64'), key, Buffer.from(sig, 'base64')));
}

/** يفصل CSR إلى (الجزء الموقَّع، التوقيع) */
function splitCsr(csrForApi: string) {
  const pem = Buffer.from(csrForApi, 'base64').toString('utf8');
  const der = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
  const head = (p: number) => {
    let l = der[p + 1];
    let h = 2;
    if (l & 0x80) {
      const n = l & 0x7f;
      l = 0;
      for (let i = 0; i < n; i++) l = (l << 8) | der[p + 2 + i];
      h += n;
    }
    return { h, l };
  };
  const root = head(0);
  const infoStart = root.h;
  const info = head(infoStart);
  const infoDer = der.subarray(infoStart, infoStart + info.h + info.l);
  const algStart = infoStart + info.h + info.l;
  const alg = head(algStart);
  const sigStart = algStart + alg.h + alg.l;
  const sig = head(sigStart);
  return { infoDer, signature: der.subarray(sigStart + sig.h + 1, sigStart + sig.h + sig.l), pem };
}

// 1) طلب بمفتاح الاختبار: مطابق لبناء الخادم بايتًا ببايت، وتوقيعه صالح
const fixed = splitCsr(out.csrForApi);
check('CSR: الجزء الموقَّع مطابق للخادم', fixed.infoDer.equals(Buffer.from(fx.csr.infoB64, 'base64')));
check('CSR: توقيع الكاشير صالح', verify('sha256', fixed.infoDer, key, fixed.signature));

// 2) طلب بمفتاح وُلّد على الجهاز
const devKey = createPublicKey({ key: Buffer.from(out.devicePublicKeySpkiB64, 'base64'), format: 'der', type: 'spki' });
const dev = splitCsr(out.deviceCsrForApi);
check('CSR بمفتاح الجهاز: توقيع صالح', verify('sha256', dev.infoDer, devKey, dev.signature));
check('CSR بمفتاح الجهاز: المفتاح العام داخل الطلب', dev.infoDer.includes(Buffer.from(out.devicePublicKeySpkiB64, 'base64')));
check('CSR: صيغة PEM', /^-----BEGIN CERTIFICATE REQUEST-----\n[\s\S]+\n-----END CERTIFICATE REQUEST-----\n$/.test(dev.pem));

// 3) مستند وقّعه الكاشير لحظة البيع: الخادم يعيد بناءه من بياناته ويجمّع الملف — مطابق لملف الكاشير
const devPath = join(dir, 'dart_device_doc.json');
if (existsSync(devPath)) {
  const dd = JSON.parse(readFileSync(devPath, 'utf8'));
  const ubl = ublFromDevice(dd.doc.ubl);
  const hash = hashXml(buildCanonicalXml(ubl));
  check('مستند البيع: التجزئة من بيانات الجهاز مطابقة', hash === dd.doc.hash);
  check('مستند البيع: توقيع الجهاز صالح', verify('sha256', Buffer.from(hash, 'base64'), key, Buffer.from(dd.doc.signature, 'base64')));
  const signed = assembleSigned(ubl, hash, dd.doc.signature, {
    certificateBase64: dd.cert.certificateBase64, issuer: dd.cert.issuer, serial: dd.cert.serial,
    publicKeyDer: Buffer.from(dd.cert.publicKeyDer, 'base64'), signature: Buffer.from(dd.cert.certSignature, 'base64'),
  }, new Date(dd.doc.signingTime));
  check('مستند البيع: الملف الذي يجمّعه الخادم مطابق لملف الكاشير بايتًا ببايت', signed.xml === dd.xml);
  check('مستند البيع: رمز QR مطابق', signed.qr === dd.doc.qr);
}

console.log(`${ok}/${total} فحص ناجح عند الخادم`);
process.exit(ok === total && total > 0 ? 0 : 1);
