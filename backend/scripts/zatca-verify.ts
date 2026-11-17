/** يتحقق الخادم من تواقيع الكاشير (ناتج اختبار zatca_golden_test.dart). التشغيل: npx ts-node scripts/zatca-verify.ts */
import { createPublicKey, verify } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';

const dir = join(__dirname, '..', '..', 'cashier_app', 'test', 'fixtures');
const fx = JSON.parse(readFileSync(join(dir, 'zatca_golden.json'), 'utf8'));
const sigs: Record<string, string> = JSON.parse(readFileSync(join(dir, 'dart_signatures.json'), 'utf8'));
const key = createPublicKey({ key: Buffer.from(fx.publicKeySpkiB64, 'base64'), format: 'der', type: 'spki' });
let ok = 0;
for (const [hash, sig] of Object.entries(sigs)) {
  const valid = verify('sha256', Buffer.from(hash, 'base64'), key, Buffer.from(sig, 'base64'));
  console.log(valid ? 'ok  ' : 'FAIL', hash.slice(0, 16));
  if (valid) ok++;
}
console.log(`${ok}/${Object.keys(sigs).length} توقيع من الكاشير صالح عند الخادم`);
process.exit(ok === Object.keys(sigs).length && ok > 0 ? 0 : 1);
